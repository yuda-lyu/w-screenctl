// unit：src/chromeManager.mjs 之關閉與停止（帳本 CHR-01）
//
// 以 wpw.setBrowserTypeForTest 之替身啟動，不起瀏覽器。替身之 context 照 Playwright 之次序：先發出 'close'，close() 之 promise 才完成。
// 多數案以閘門扣住流程；案失敗時流程仍在，收尾之次序見 afterEach。

import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import path from 'node:path'
import { mock } from 'node:test'
import { fileURLToPath } from 'node:url'
import wpw from 'w-playwright'
import ChromeManager from '../src/chromeManager.mjs'
import './tools/denyBrowser.mjs'

const fdTmp = path.join(path.dirname(fileURLToPath(import.meta.url)), '_tmp', 'unit-chromeClose')
const DIR = path.join(fdTmp, 'profile')
const UNEXPECTED = 'context closed unexpectedly'
const NOT_OPEN = { closed: false, reason: 'closed' }
const FAILED = { code: 'E_CLOSE_FAILED', message: 'failed to close chrome' }

const tick = () => new Promise((resolve) => setImmediate(resolve))

// 閘門：由案內放行；案失敗而未放行者於 afterEach 補放
let gates = []
function genGateP() {
    let open
    const p = new Promise((resolve) => {
        open = resolve
    })
    gates.push(open)
    return { p, open }
}

describe('unit-chromeClose：Chrome 之關閉與停止', () => {

    let restore = null
    let ctxs = []
    let managers = []
    let onLaunch = null // 啟動前執行；可拋錯或等待
    let onClose = null // close() 內、發出 'close' 之後執行
    let origError = null

    function genContext() {
        const ev = new EventEmitter()
        let closed = false
        const ctx = {
            closes: 0,
            isClosed: () => closed,
            pages: () => [{ url: () => 'about:blank' }],
            once: (name, f) => ev.once(name, f),
            die() {
                closed = true
                ev.emit('close')
            },
            async close() {
                ctx.closes += 1
                ctx.die()
                if (onClose) await onClose()
            },
        }
        return ctx
    }

    before(() => fs.mkdirSync(fdTmp, { recursive: true }))
    after(() => fs.rmSync(fdTmp, { recursive: true, force: true }))
    beforeEach(() => {
        ctxs = []
        onLaunch = onClose = null
        restore = wpw.setBrowserTypeForTest({
            launch: async () => {
                throw new Error('non-persistent launch must not be used')
            },
            launchPersistentContext: async () => {
                if (onLaunch) await onLaunch()
                const ctx = genContext()
                ctxs.push(ctx)
                return ctx
            },
        })
        origError = console.error
        console.error = () => {} // 關閉失敗之摘要，與本檔所驗無關
    })
    // 先還原（回到 denyBrowser 之拒絕層）再放行閘門，最後等各管理器之佇列排空：
    // 案失敗而仍在跑之流程若走到啟動，只會被拒絕並記錄，且不留到下一案
    afterEach(async () => {
        restore()
        for (const f of gates) f()
        gates = []
        await Promise.all(managers.map((m) => m._enqueue(() => {})))
        managers = []
        console.error = origError
    })

    const genManager = () => {
        const m = new ChromeManager()
        managers.push(m)
        return m
    }
    const open = (m, more) => {
        const p = m.open({ userDataDir: DIR, ...more })
        p.catch(() => {}) // 案先失敗而無人等候時，不成為未處理之拒絕
        return p
    }

    describe('主動關閉期間之 lastError', () => {
        it('DELETE：close 事件先於 close() 完成 → 期間與之後皆無 lastError', async () => {
            const m = genManager()
            await open(m)
            const g = genGateP()
            onClose = () => g.p
            const p = m.close()
            await tick()
            assert.deepEqual([ctxs[0].closes, ctxs[0].isClosed()], [1, true], '[前提] close 事件已發出而 close() 未完成')
            assert.deepEqual(m.snapshot(), { driver: 'playwright', state: 'closed' })
            g.open()
            assert.deepEqual(await p, { closed: true })
            assert.deepEqual(m.snapshot(), { driver: 'playwright', state: 'closed' })
        })

        it('replace：關閉舊的期間無 lastError；換上之 Chrome 之後自行結束 → 照常記錄', async () => {
            const m = genManager()
            await open(m)
            const g = genGateP()
            onClose = () => g.p
            const p = open(m, { mode: 'replace' })
            await tick()
            assert.equal(ctxs[0].isClosed(), true, '[前提] 舊的已發出 close')
            assert.deepEqual(m.snapshot(), { driver: 'playwright', state: 'closed' })
            g.open()
            assert.equal((await p).reused, false)
            assert.equal(m.snapshot().state, 'open')
            ctxs[1].die()
            assert.deepEqual(m.snapshot(), { driver: 'playwright', state: 'closed', lastError: UNEXPECTED })
        })

        it('主動關閉失敗之後再開啟者自行結束 → 照常記錄（關閉中之標記已清除）', async () => {
            const m = genManager()
            await open(m)
            onClose = () => Promise.reject(new Error('close boom'))
            await assert.rejects(m.close(), FAILED)
            assert.deepEqual(m.snapshot(), { driver: 'playwright', state: 'closed', lastError: 'close_failed: the operation failed' })
            onClose = null
            await open(m)
            assert.equal(m.lastError, null, '開啟成功即清除')
            ctxs[1].die()
            assert.equal(m.snapshot().lastError, UNEXPECTED)
        })
    })

    describe('Chrome 已自行結束後之關閉', () => {
        it('DELETE → closed:false，保留原因並清掉殘留；再次 DELETE 相同；下一次開啟成功才清除原因', async () => {
            const m = genManager()
            await open(m)
            ctxs[0].die()
            for (let i = 0; i < 2; i++) {
                assert.deepEqual(await m.close(), NOT_OPEN)
                assert.deepEqual(m.snapshot(), { driver: 'playwright', state: 'closed', lastError: UNEXPECTED })
                assert.deepEqual([m.context, m.createdAt], [null, null])
            }
            assert.equal(ctxs[0].closes, 0, '已結束者不再呼叫 close()')
            onLaunch = () => Promise.reject(new Error('launch boom'))
            await assert.rejects(open(m), { message: 'browser launch failed' })
            assert.equal(m.snapshot().lastError, 'browser launch failed')
            onLaunch = null
            await open(m)
            assert.equal(m.lastError, null)
        })

        it('直接再開而啟動失敗 → 前一個之殘留已清掉，原因為這次之失敗', async () => {
            const m = genManager()
            await open(m)
            ctxs[0].die()
            onLaunch = () => Promise.reject(new Error('launch boom'))
            await assert.rejects(open(m), { message: 'browser launch failed' })
            assert.deepEqual([m.context, m.createdAt], [null, null])
            assert.deepEqual(m.snapshot(), { driver: 'playwright', state: 'closed', lastError: 'browser launch failed' })
        })

        it('停止 → 不再呼叫 close()，清掉殘留而保留原因', async () => {
            const m = genManager()
            await open(m)
            ctxs[0].die()
            assert.deepEqual(await m.shutdown(), { shutdown: true })
            assert.equal(ctxs[0].closes, 0)
            assert.deepEqual([m.context, m.createdAt], [null, null])
            assert.equal(m.snapshot().lastError, UNEXPECTED)
        })

        it('停止時仍開啟者 → 關閉它，且等關閉完成才算停止完成', async () => {
            const m = genManager()
            await open(m)
            const g = genGateP()
            onClose = () => g.p
            let done = false
            const p = m.shutdown().finally(() => {
                done = true
            })
            await tick()
            assert.deepEqual([ctxs[0].closes, done], [1, false], '關閉尚未完成')
            g.open()
            assert.deepEqual(await p, { shutdown: true })
            assert.equal(ctxs[0].closes, 1)
            assert.deepEqual([m.context, m.snapshot()], [null, { driver: 'playwright', state: 'closed' }])
        })
    })

    describe('ctx.close() 同步拋錯與非同步拒絕之處置相同', () => {
        for (const [name, close] of [
            ['同步拋錯', () => {
                throw new Error('close boom')
            }],
            ['非同步拒絕', () => Promise.reject(new Error('close boom'))],
        ]) {
            it(`${name} → 以 E_CLOSE_FAILED 拒絕、清狀態、lastError 為 close_failed；之後可再開啟`, async () => {
                const m = genManager()
                await open(m)
                ctxs[0].close = close
                await assert.rejects(m.close(), FAILED)
                assert.deepEqual([m.context, m.createdAt, m.lastError], [null, null, 'close_failed: the operation failed'])
                assert.equal((await open(m)).reused, false)
            })
        }
    })

    // README〈關閉 Chrome〉：回成功者必已關閉（或本來就沒開）。關閉之時限 5 秒，其後再等 30 秒
    describe('關閉失敗或未完成 → 不回成功，直到確定已關閉或再次開啟成功', () => {
        const LATE = 'close_failed: context.close timeout[5000ms]'
        const flush = async () => {
            for (let i = 0; i < 10; i++) await tick()
        }
        // 開始關閉（或停止）；回傳結果（尚無結果者為 null）
        const closing = (m, name = 'close') => {
            const r = { v: null }
            m[name]().then((v) => {
                r.v = v
            }, (err) => {
                r.v = { code: err.code, message: err.message }
            })
            return r
        }
        const pass = async (ms) => {
            await flush()
            mock.timers.tick(ms)
            await flush()
        }
        // 開啟後以閘門扣住 close()
        const openHeld = async () => {
            const m = genManager()
            await open(m)
            const g = genGateP()
            onClose = () => g.p
            mock.timers.enable({ apis: ['setTimeout'] })
            return { m, g }
        }
        afterEach(() => mock.timers.reset())

        it('逾 5 秒而於其後 30 秒內關完 → closed:true，不留 lastError', async () => {
            const { m, g } = await openHeld()
            const r = closing(m)
            await pass(5000)
            assert.deepEqual([r.v, m.snapshot().lastError], [null, LATE], '仍在關閉，尚無結果')
            await pass(29999)
            assert.equal(r.v, null)
            g.open()
            await flush()
            assert.deepEqual(r.v, { closed: true })
            assert.deepEqual(m.snapshot(), { driver: 'playwright', state: 'closed' })
            assert.deepEqual(await m.close(), NOT_OPEN, '已關閉後為本來就沒開')
        })

        it('滿 35 秒仍未關完 → 失敗；再次關閉不重新呼叫 close()，等同一次關閉之結果，關完後才回成功', async () => {
            const { m, g } = await openHeld()
            const r1 = closing(m)
            await pass(5000)
            await pass(30000)
            assert.deepEqual(r1.v, FAILED)
            assert.deepEqual([m.context, m.createdAt, m.lastError], [null, null, LATE])
            const r2 = closing(m)
            await pass(5000)
            await pass(29999)
            assert.equal(r2.v, null, '仍在關閉')
            await pass(1)
            assert.deepEqual(r2.v, FAILED)
            const r3 = closing(m)
            await flush()
            g.open()
            await flush()
            assert.deepEqual(r3.v, { closed: true })
            assert.deepEqual(m.snapshot(), { driver: 'playwright', state: 'closed' })
            assert.equal(ctxs[0].closes, 1)
            assert.deepEqual(await m.close(), NOT_OPEN)
        })

        it('逾 5 秒後才失敗 → 失敗；其後不成為未處理之拒絕', async () => {
            const { m } = await openHeld()
            let fail
            onClose = () => new Promise((resolve, reject) => {
                fail = reject
                gates.push(resolve)
            })
            const unhandled = []
            const onUnhandled = (err) => unhandled.push(err)
            process.on('unhandledRejection', onUnhandled)
            try {
                const r1 = closing(m)
                await pass(5000)
                await pass(30000)
                assert.deepEqual(r1.v, FAILED)
                fail(new Error('late boom'))
                await flush()
                assert.deepEqual(unhandled, [])
                await assert.rejects(m.close(), FAILED)
                assert.equal(m.lastError, 'close_failed: the operation failed')
            }
            finally {
                process.off('unhandledRejection', onUnhandled)
            }
        })

        it('關閉失敗後再次關閉 → 仍失敗，不重新呼叫 close()', async () => {
            const m = genManager()
            await open(m)
            onClose = () => Promise.reject(new Error('close boom'))
            for (let i = 0; i < 3; i++) await assert.rejects(m.close(), FAILED)
            assert.equal(ctxs[0].closes, 1)
            assert.equal(m.snapshot().lastError, 'close_failed: the operation failed')
        })

        it('關閉失敗後再開啟成功 → 不再記得前一次之失敗：新的自行結束者為本來就沒開，正常關閉者為成功', async () => {
            const m = genManager()
            await open(m)
            onClose = () => Promise.reject(new Error('close boom'))
            await assert.rejects(m.close(), FAILED)
            onClose = null
            await open(m)
            ctxs[1].die()
            assert.deepEqual(await m.close(), NOT_OPEN)
            await open(m)
            assert.deepEqual(await m.close(), { closed: true })
            assert.deepEqual(ctxs.map((c) => c.closes), [1, 0, 1])
        })

        it('replace：關閉舊的失敗 → 照常啟動新的；啟動也失敗者，其後之關閉回失敗', async () => {
            const m = genManager()
            await open(m)
            onClose = () => Promise.reject(new Error('close boom'))
            assert.equal((await open(m, { mode: 'replace' })).state, 'open')
            assert.deepEqual([ctxs.length, m.lastError], [2, null])
            onLaunch = () => Promise.reject(new Error('launch boom'))
            await assert.rejects(open(m, { mode: 'replace' }), { message: 'browser launch failed' })
            assert.equal(ctxs[1].closes, 1, '[前提] 舊的已試過關閉')
            await assert.rejects(m.close(), FAILED)
        })

        // 開啟而扣住啟動，推進至啟動逾時與清理寬限皆滿；回傳 open() 之錯誤
        const launchLate = async (m, g, opts) => {
            const started = genGateP()
            onLaunch = () => {
                started.open()
                return g.p
            }
            mock.timers.enable({ apis: ['setTimeout'] })
            let err = null
            const p = open(m, opts)
            p.catch((e) => {
                err = e
            })
            await Promise.race([started.p, p]) // 啟動前之檢查以真實時間進行，走到啟動才推進計時器
            await pass(20000)
            assert.equal(m.lastError, 'launchPersistentContext timeout[20000ms]', '[前提] 已開始啟動而逾時')
            await pass(30000)
            return err
        }

        it('啟動逾時而 Chrome 仍未出現 → 之後之關閉回失敗；啟動終告失敗者（沒有 Chrome），再次關閉即成功', async () => {
            const m = genManager()
            const g = genGateP()
            const err = await launchLate(m, { p: g.p.then(() => Promise.reject(new Error('launch boom'))) })
            assert.equal(err?.code, 'TIMEOUT')
            const r1 = closing(m)
            await pass(5000)
            await pass(30000)
            assert.deepEqual(r1.v, FAILED)
            g.open()
            await flush()
            assert.deepEqual(await m.close(), { closed: true })
            assert.deepEqual(m.snapshot(), { driver: 'playwright', state: 'closed' })
        })

        it('啟動逾時後才出現之 Chrome 隨即關閉：未關完者之後之關閉回失敗，關完後才成功', async () => {
            const m = genManager()
            const [g, gClose] = [genGateP(), genGateP()]
            onClose = () => gClose.p
            assert.equal((await launchLate(m, g))?.code, 'TIMEOUT')
            g.open()
            await flush()
            assert.equal(ctxs[0]?.closes, 1, '晚到者隨即關閉')
            const r1 = closing(m)
            await pass(5000)
            await pass(30000)
            assert.deepEqual(r1.v, FAILED)
            gClose.open()
            await flush()
            assert.deepEqual(await m.close(), { closed: true })
        })

        it('replace：舊的關閉失敗、新的啟動逾時 → 即使新的已關完，之後之關閉仍回失敗；沒有未處理之拒絕', async () => {
            const m = genManager()
            await open(m)
            onClose = () => Promise.reject(new Error('close boom'))
            const g = genGateP()
            const unhandled = []
            const onUnhandled = (err) => unhandled.push(err)
            process.on('unhandledRejection', onUnhandled)
            try {
                assert.equal((await launchLate(m, g, { mode: 'replace' }))?.code, 'TIMEOUT')
                onClose = null
                g.open()
                await flush()
                assert.deepEqual([ctxs.length, unhandled], [2, []])
                await assert.rejects(m.close(), FAILED)
            }
            finally {
                process.off('unhandledRejection', onUnhandled)
            }
        })

        // 帳本 CHR-01：replace 時前後兩個 Chrome 皆未確定關完者，兩者都有結果後才判定
        describe('replace：舊的關閉失敗、新的啟動逾時而仍在關閉', () => {
            // 舊的已確定關閉失敗；新的晚到，扣住其關閉
            const openBoth = async () => {
                const m = genManager()
                await open(m)
                onClose = () => Promise.reject(new Error('close boom'))
                const [g, gClose] = [genGateP(), genGateP()]
                assert.equal((await launchLate(m, g, { mode: 'replace' }))?.code, 'TIMEOUT')
                onClose = () => gClose.p
                g.open()
                await flush()
                assert.deepEqual(ctxs.map((c) => c.closes), [1, 1], '[前提] 兩個都已開始關閉')
                return { m, gClose }
            }

            it('關閉等到新的也有結果才回失敗，不提早回覆', async () => {
                const { m, gClose } = await openBoth()
                const r = closing(m)
                await flush()
                assert.equal(r.v, null, '新的仍在關閉')
                await pass(5000)
                await pass(10000)
                assert.equal(r.v, null, '新的仍在關閉')
                gClose.open()
                await flush()
                assert.deepEqual(r.v, FAILED)
                assert.deepEqual(ctxs.map((c) => c.closes), [1, 1], '不重新呼叫 close()')
            })

            it('新的始終關不完 → 等候之上限仍為 35 秒', async () => {
                const { m } = await openBoth()
                const r = closing(m)
                await pass(5000)
                await pass(29999)
                assert.equal(r.v, null)
                await pass(1)
                assert.deepEqual(r.v, FAILED)
            })
        })

        // README〈停止〉：停止時等先前尚未關完之 Chrome；一個實例之收尾共 60 秒，其中停止伺服器至多 10 秒
        describe('停止時先前之關閉尚未確定關完', () => {
            const DONE = { shutdown: true }
            let now = null
            beforeEach(() => {
                now = mock.method(performance, 'now', () => 1000)
            })
            afterEach(() => now.mock.restore())

            // DELETE 已逾 35 秒而回失敗，Chrome 仍在關閉
            const openLeft = async () => {
                const { m, g } = await openHeld()
                const r = closing(m)
                await pass(5000)
                await pass(30000)
                assert.deepEqual([r.v, m.isOpen()], [FAILED, false], '[前提] 已回失敗')
                return { m, g }
            }

            it('等同一次關閉，關完才算停止完成；不重新呼叫 close()', async () => {
                const { m, g } = await openLeft()
                const r = closing(m, 'shutdown')
                await pass(5000)
                await pass(10000)
                assert.equal(r.v, null, '仍在關閉')
                g.open()
                await flush()
                assert.deepEqual(r.v, DONE)
                assert.deepEqual([ctxs[0].closes, m.context, m.snapshot()], [1, null, { driver: 'playwright', state: 'closed' }])
            })

            it('啟動逾時後才出現之 Chrome 仍在關閉者亦同', async () => {
                const m = genManager()
                const [g, gClose] = [genGateP(), genGateP()]
                onClose = () => gClose.p
                assert.equal((await launchLate(m, g))?.code, 'TIMEOUT')
                g.open()
                await flush()
                const r = closing(m, 'shutdown')
                await flush()
                assert.deepEqual([ctxs[0]?.closes, r.v], [1, null], '晚到者仍在關閉')
                gClose.open()
                await flush()
                assert.deepEqual(r.v, DONE)
            })

            it('始終關不完 → 至多再等 35 秒，照常完成並警告', async () => {
                const { m } = await openLeft()
                const lines = []
                console.error = (s) => lines.push(s)
                const r = closing(m, 'shutdown')
                await pass(5000)
                await pass(29999)
                assert.equal(r.v, null)
                await pass(1)
                assert.deepEqual(r.v, DONE)
                assert.equal(lines.length, 1)
                assert.match(lines[0], /context\.close failed; chromium may leak/)
            })

            it('先前之關閉已確定失敗 → 不等候，照常完成', async () => {
                const m = genManager()
                await open(m)
                onClose = () => Promise.reject(new Error('close boom'))
                await assert.rejects(m.close(), FAILED)
                mock.timers.enable({ apis: ['setTimeout'] })
                const r = closing(m, 'shutdown')
                await flush()
                assert.deepEqual([r.v, ctxs[0].closes], [DONE, 1])
            })

            // 排隊所用之毫秒數 → 其後至多再等之毫秒數（停止開始後共 45 秒，且不超過關閉本身之 35 秒）
            for (const [used, left] of [[9000.7, 35000], [20000, 25000], [42000.5, 2999], [45000, 0], [50000, 0]]) {
                it(`停止前已有作業佔用 ${used} 毫秒 → 其後至多再等 ${left} 毫秒`, async () => {
                    const { m } = await openLeft()
                    const gate = genGateP()
                    m._enqueue(() => gate.p)
                    const r = closing(m, 'shutdown')
                    await flush()
                    now.mock.mockImplementation(() => 1000 + used)
                    gate.open()
                    const first = Math.min(5000, left)
                    if (left > 0) {
                        await pass(first - 1)
                        assert.equal(r.v, null, '尚未到時限')
                        await pass(1)
                        if (left > first) {
                            await pass(left - first - 1)
                            assert.equal(r.v, null, '尚未到時限')
                            await pass(1)
                        }
                    }
                    await pass(0) // 時限為 0 者於下一輪計時器到期
                    await pass(0)
                    assert.deepEqual(r.v, DONE)
                })
            }

            it('佔用已逾上限而先前之關閉其後已完成 → 視為已關完，不警告', async () => {
                const { m, g } = await openLeft()
                const lines = []
                console.error = (s) => lines.push(s)
                const gate = genGateP()
                m._enqueue(() => gate.p)
                const r = closing(m, 'shutdown')
                now.mock.mockImplementation(() => 1000 + 50000)
                g.open()
                await flush()
                gate.open()
                await flush()
                assert.deepEqual([r.v, m.snapshot(), lines], [DONE, { driver: 'playwright', state: 'closed' }, []])
            })

            it('佔用已逾上限，於最後一次確認前才關完 → 視為已關完', async () => {
                const { m, g } = await openLeft()
                const gate = genGateP()
                m._enqueue(() => gate.p)
                const r = closing(m, 'shutdown')
                now.mock.mockImplementation(() => 1000 + 50000)
                await flush()
                gate.open()
                await pass(0) // 第一次確認：仍在關閉
                assert.equal(r.v, null, '[前提] 尚有最後一次確認')
                g.open()
                await flush()
                assert.deepEqual([r.v, m.snapshot()], [DONE, { driver: 'playwright', state: 'closed' }])
            })
        })
    })

    describe('停止後不再啟動', () => {
        const REFUSED = { message: 'shutdown_in_progress', chromeState: 'closed' }

        it('排隊中之 open（replace）於輪到時已在停止 → 與入口相同之錯誤，不啟動、不建立資料夾', async () => {
            const m = genManager()
            const g = genGateP()
            const started = genGateP()
            onLaunch = () => {
                started.open()
                return g.p
            }
            const p1 = open(m)
            await Promise.race([started.p, p1]) // 走到啟動才算「已開始」；未走到即被拒者由 p1 拋出
            assert.equal(ctxs.length, 0, '[前提] 第一次啟動仍在進行')
            const dir2 = path.join(fdTmp, 'profile-late')
            const p2 = m.open({ userDataDir: dir2, mode: 'replace' })
            const r2 = assert.rejects(p2, REFUSED)
            const p3 = m.shutdown()
            g.open()
            assert.equal((await p1).state, 'open', '停止前已開始者照常完成')
            await r2
            assert.deepEqual(await p3, { shutdown: true })
            assert.equal(ctxs.length, 1, '只啟動過一次')
            assert.equal(ctxs[0].closes, 1, '已啟動者由停止程序關閉')
            assert.equal(fs.existsSync(dir2), false)
            await assert.rejects(open(m), REFUSED, '入口')
        })

        it('replace 正在關閉舊的時開始停止 → 不啟動新的', async () => {
            const m = genManager()
            await open(m)
            const g = genGateP()
            onClose = () => g.p
            const r2 = assert.rejects(open(m, { mode: 'replace' }), REFUSED)
            await tick()
            assert.equal(ctxs[0].closes, 1, '[前提] 正在關閉舊的')
            const p3 = m.shutdown()
            g.open()
            await r2
            assert.deepEqual(await p3, { shutdown: true })
            assert.deepEqual([ctxs.length, ctxs[0].closes], [1, 1])
        })

        it('開始停止而佇列仍有作業 → 之後之 open 於入口即被拒，不等佇列', async () => {
            const m = genManager()
            const g = genGateP()
            const p1 = m._enqueue(() => g.p)
            const p3 = m.shutdown()
            let err = null
            const p2 = open(m).catch((e) => {
                err = e
            })
            await tick()
            assert.deepEqual([err?.message, err?.chromeState], ['shutdown_in_progress', 'closed'], '佇列之作業仍未放行')
            g.open()
            await Promise.all([p1, p2, p3])
            assert.equal(ctxs.length, 0)
        })

        it('排隊中之 open（沿用）同樣被拒，不導頁', async () => {
            const m = genManager()
            await open(m)
            const g = genGateP()
            const p1 = m._enqueue(() => g.p)
            const r2 = assert.rejects(open(m, { url: 'https://a.example/' }), REFUSED)
            const p3 = m.shutdown()
            g.open()
            await Promise.all([p1, r2, p3])
        })
    })
})
