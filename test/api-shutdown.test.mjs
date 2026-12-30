// api：server.gracefulShutdown() 之失敗紀錄（SC5／SC-D4；sgud/rule/rulebook.md〈ERR-01〉）、停止訊號之監聽（LANE-01）
//
// gracefulShutdown 於 chromeManager.shutdown() 與 server.stop() 失敗時各印一行 console.error。
// 修前以 `err.message` 取訊息：字串型 reject 印 `failed: undefined`，null／undefined 之 reject 於 catch 內再拋 TypeError，
// 使關機流程中斷（process.exit 永遠不會被呼叫）。修後以 wsemi getErrorMessage 取訊息：字串印原文，且對任何 reject 值不拋錯。
//
// process.exit 以替身取代（只記錄離開碼、不真的結束測試行程）；server.stop 以替身模擬失敗後還原，再由 harness 真正停掉。
// 同步方式：gracefulShutdown() 回傳之 promise 於呼叫 process.exit 後 resolve，直接 await，不 sleep。埠：8784~8790、8797（>= 8000，固定不隨機）。

import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { makeHarness } from './tools/apiHarness.mjs'

const fdTest = path.dirname(fileURLToPath(import.meta.url))
const fdTmp = path.join(fdTest, '_tmp', 'api-shutdown')
const fdHome = path.join(fdTmp, 'home')

const TOKEN = 'shutdown-token-0123456789abcdef'

const P_SIGNAL = 8790
const P_SIGNAL2 = 8797

function makeChrome(shutdownImpl) {
    return {
        isOpen: () => false,
        snapshot: () => ({ state: 'closed' }),
        withPage: async () => {
            throw new Error('not used')
        },
        open: async () => ({ state: 'closed' }),
        close: async () => ({ closed: false, reason: 'closed' }),
        shutdown: shutdownImpl,
    }
}

const H = makeHarness({ defaults: () => ({ token: TOKEN, auditLog: false }) })

describe('api-shutdown：gracefulShutdown 之失敗紀錄', function() {

    let realExit = null
    let exitCodes = []

    before(() => {
        fs.rmSync(fdTmp, { recursive: true, force: true })
        fs.mkdirSync(fdHome, { recursive: true })
        H.clearEnv()
        H.useFakeHome(fdHome)
    })

    beforeEach(() => {
        exitCodes = []
        realExit = process.exit
        process.exit = (code) => {
            exitCodes.push(code)
        }
    })

    afterEach(async () => {
        process.exit = realExit
        await H.stopAll()
    })

    after(() => {
        H.restoreHome()
        H.restoreEnv()
        fs.rmSync(fdTmp, { recursive: true, force: true })
    })

    // 執行關機並回傳期間之 console 輸出
    async function shutdownWith(srv) {
        const { lines } = await H.captureConsole(() => srv.gracefulShutdown())
        return lines
    }

    // chromeManager.shutdown() 失敗之各種 reject 值 → 對應之紀錄行
    const CHROME_CASES = [
        ['Error', () => new Error('chrome boom'), '[shutdown] chromeManager.shutdown failed: chrome boom'],
        ['字串（修前印 undefined）', () => 'chrome string boom', '[shutdown] chromeManager.shutdown failed: chrome string boom'],
    ]
    let port = 8784
    for (const [label, mk, expected] of CHROME_CASES) {
        const p = port++
        it(`chromeManager.shutdown 以 ${label} reject → 紀錄原訊息，仍繼續停 server 並以 0 結束`, async function() {
            const cm = makeChrome(async () => {
                throw mk()
            })
            const srv = await H.start({ port: p, chromeManager: cm })
            const lines = await shutdownWith(srv)
            assert.ok(lines.includes(expected), `應含「${expected}」，實際：\n${lines.join('\n')}`)
            assert.deepEqual(exitCodes, [0], '應呼叫 process.exit(0) 一次')
        })
    }

    for (const [label, v] of [['null', null], ['undefined', undefined]]) {
        const p = port++
        it(`chromeManager.shutdown 以 ${label} reject → 不使關機流程中斷（修前於 catch 內再拋 TypeError，process.exit 不會被呼叫）`, async function() {
            const cm = makeChrome(async () => {
                throw v
            })
            const srv = await H.start({ port: p, chromeManager: cm })
            const lines = await shutdownWith(srv)
            const l = lines.find((x) => x.startsWith('[shutdown] chromeManager.shutdown failed:'))
            assert.ok(l !== undefined, `應有失敗紀錄行，實際：\n${lines.join('\n')}`)
            assert.ok(!/undefined|null/.test(l), `紀錄不得含 undefined／null 字樣：${l}`)
            assert.deepEqual(exitCodes, [0], '應呼叫 process.exit(0) 一次')
        })
    }

    // server.stop() 失敗：以替身模擬，之後還原由 harness 真正停掉
    for (const [label, mk, expected] of [
        ['Error', () => new Error('stop boom'), '[shutdown] server.stop failed: stop boom'],
        ['字串（修前印 undefined）', () => 'stop string boom', '[shutdown] server.stop failed: stop string boom'],
    ]) {
        const p = port++
        it(`server.stop 以 ${label} reject → 紀錄原訊息並以 0 結束`, async function() {
            const srv = await H.start({ port: p, chromeManager: makeChrome(async () => ({ shutdown: true })) })
            const realStop = srv.stop
            srv.stop = async () => {
                throw mk()
            }
            let lines
            try {
                lines = await shutdownWith(srv)
            }
            finally {
                srv.stop = realStop
            }
            assert.ok(lines.includes(expected), `應含「${expected}」，實際：\n${lines.join('\n')}`)
            assert.deepEqual(exitCodes, [0], '應呼叫 process.exit(0) 一次')
        })
    }

    it('失敗紀錄之文字含帳密者遮蔽帳密，其餘文字照留', async () => {
        const srv = await H.start({
            port: P_SIGNAL,
            chromeManager: makeChrome(async () => {
                throw new Error('cannot reach https://user1:pw-Zq7hunter@h.example/x')
            }),
        })
        const realStop = srv.stop
        srv.stop = async () => {
            throw new Error('stop refused: password=pw-Zq7hunter')
        }
        let out
        try {
            out = (await shutdownWith(srv)).join('\n')
        }
        finally {
            srv.stop = realStop
        }
        assert.ok(!out.includes('pw-Zq7hunter'), out)
        assert.match(out, /chromeManager\.shutdown failed: cannot reach https:\/\/.*h\.example\/x/)
        assert.match(out, /server\.stop failed: stop refused: password=/)
    })

    describe('停止訊號之監聽', () => {
        const SIGNALS = ['SIGTERM', 'SIGINT']
        const counts = () => SIGNALS.map((s) => process.listenerCount(s))
        const noChrome = () => makeChrome(async () => ({ shutdown: true }))
        // 只呼叫本案期間新增之監聽，不觸發測試框架自己者
        const newListeners = (sig, base) => process.listeners(sig).filter((f) => !base.includes(f))
        // 等停止程序走到 process.exit。須有上限：沒有上限之迴圈於案逾時後仍在轉，測試行程不會結束
        const waitExit = async () => {
            const t0 = Date.now()
            while (exitCodes.length === 0) {
                assert.ok(Date.now() - t0 < 10000, '停止程序未走到 process.exit')
                await new Promise((resolve) => setImmediate(resolve))
            }
        }

        it('同一行程反覆起停 20 次（直接呼叫 server.stop()）→ 監聽數不增加；執行期間各訊號恰一個', async function() {
            this.timeout(60000)
            const base = counts()
            for (let i = 0; i < 20; i++) {
                const srv = await H.start({ port: P_SIGNAL, chromeManager: noChrome() })
                assert.deepEqual(counts(), base.map((n) => n + 1), `第 ${i + 1} 次啟動後`)
                await H.stop(srv)
                assert.deepEqual(counts(), base, `第 ${i + 1} 次停止後`)
            }
        })

        it('已停止之實例不再因訊號結束行程；同時執行中之另一實例照常收到', async () => {
            const base = Object.fromEntries(SIGNALS.map((s) => [s, process.listeners(s)]))
            const srvA = await H.start({ port: P_SIGNAL, chromeManager: noChrome() })
            const srvB = await H.start({ port: P_SIGNAL2, chromeManager: noChrome() })
            await H.stop(srvA)
            for (const s of SIGNALS) assert.equal(newListeners(s, base[s]).length, 1, `${s} 只剩執行中之實例`)
            const { lines } = await H.captureConsole(async () => {
                newListeners('SIGINT', base.SIGINT)[0]('SIGINT')
                await srvB.gracefulShutdown() // 已在停止中，立即返回
                await waitExit()
            })
            assert.ok(lines.includes('[SIGINT] shutting down...'), lines.join('\n'))
            assert.deepEqual(exitCodes, [0])
            assert.equal(srvB.info.started, 0, '收到訊號之實例已停止')
            assert.deepEqual(counts(), SIGNALS.map((s) => base[s].length))
        })

        it('SIGTERM 同樣觸發停止程序', async () => {
            const base = process.listeners('SIGTERM')
            await H.start({ port: P_SIGNAL, chromeManager: noChrome() })
            const { lines } = await H.captureConsole(async () => {
                newListeners('SIGTERM', base)[0]('SIGTERM')
                await waitExit()
            })
            assert.ok(lines.includes('[SIGTERM] shutting down...'), lines.join('\n'))
        })

        it('停止後再啟動 → 重新監聽，各訊號仍恰一個', async () => {
            const base = counts()
            const srv = await H.start({ port: P_SIGNAL, chromeManager: noChrome() })
            await srv.stop({ timeout: 3000 })
            assert.deepEqual(counts(), base)
            await srv.start()
            assert.deepEqual(counts(), base.map((n) => n + 1))
            await H.stop(srv)
            assert.deepEqual(counts(), base)
        })

        // README〈同時執行與等候〉：同一行程有多個實例時，全部都關閉 Chrome 並停止之後才結束行程
        describe('同一行程有兩個實例', () => {
            // 兩個實例之 Chrome 關閉各由閘門扣住；events 依序記錄
            const startTwo = async () => {
                const events = []
                const open = {}
                const srv = {}
                for (const [name, port] of [['A', P_SIGNAL], ['B', P_SIGNAL2]]) {
                    const p = new Promise((resolve) => {
                        open[name] = resolve
                    })
                    srv[name] = await H.start({
                        port,
                        chromeManager: makeChrome(async () => {
                            events.push(`${name} 開始`)
                            await p
                            events.push(`${name} 完成`)
                        }),
                    })
                }
                return { events, open, srv }
            }
            // 等條件成立，有上限
            const until = async (cond, what) => {
                const t0 = Date.now()
                while (!cond()) {
                    assert.ok(Date.now() - t0 < 10000, what)
                    await new Promise((resolve) => setImmediate(resolve))
                }
            }
            // A 先完成且其伺服器已停止之後，B 仍在關閉 Chrome：此時不得結束行程
            const check = async ({ events, open, srv }, reason, begin) => {
                const { lines } = await H.captureConsole(async () => {
                    try {
                        begin()
                        assert.deepEqual(events, ['A 開始', 'B 開始'])
                        open.A()
                        await until(() => srv.A.info.started === 0, 'A 之伺服器未停止')
                        for (let i = 0; i < 20; i++) await new Promise((resolve) => setImmediate(resolve))
                        assert.deepEqual([events, exitCodes], [['A 開始', 'B 開始', 'A 完成'], []], 'B 之 Chrome 尚未關完')
                    }
                    finally {
                        // 已開始收尾者皆停止之後才返回：process.exit 之替身於案後還原，晚到之呼叫會真的結束測試行程
                        open.A()
                        open.B()
                        await waitExit()
                        await until(() => ['A', 'B'].every((n) => !events.includes(`${n} 開始`) || srv[n].info.started === 0), '伺服器未停止')
                        for (let i = 0; i < 20; i++) await new Promise((resolve) => setImmediate(resolve))
                    }
                })
                assert.deepEqual([events.at(-1), exitCodes], ['B 完成', [0]])
                assert.deepEqual([srv.A.info.started, srv.B.info.started], [0, 0])
                assert.deepEqual(lines, [`[${reason}] shutting down...`], '停止之原因只印一行')
            }

            it('收到停止訊號 → 兩者皆收尾後才結束行程，且只結束一次', async () => {
                const base = process.listeners('SIGTERM')
                const two = await startTwo()
                await check(two, 'SIGTERM', () => newListeners('SIGTERM', base).forEach((f) => f('SIGTERM')))
            })

            it('呼叫其中一個之 gracefulShutdown() → 同上', async () => {
                const two = await startTwo()
                await check(two, 'manual', () => {
                    two.srv.A.gracefulShutdown()
                })
            })

            it('其中一個已先以 server.stop() 停止 → 不結束行程；其後呼叫它之 gracefulShutdown()，仍關閉它之 Chrome', async () => {
                const two = await startTwo()
                await two.srv.A.stop({ timeout: 3000 })
                assert.deepEqual([two.events, exitCodes], [[], []])
                two.open.A()
                two.open.B()
                await H.captureConsole(() => two.srv.A.gracefulShutdown())
                assert.deepEqual([[...two.events].sort(), exitCodes], [['A 完成', 'A 開始', 'B 完成', 'B 開始'], [0]])
            })

            it('其中一個收尾期間，另一個才啟動完成 → 後者亦關閉 Chrome 並停止之後才結束行程', async () => {
                const events = []
                let openA = null
                const held = new Promise((resolve) => {
                    openA = resolve
                })
                const srvA = await H.start({
                    port: P_SIGNAL,
                    chromeManager: makeChrome(async () => {
                        await held
                        events.push('A')
                    }),
                })
                let srvB = null
                await H.captureConsole(async () => {
                    const p = srvA.gracefulShutdown()
                    try {
                        srvB = await H.start({
                            port: P_SIGNAL2,
                            chromeManager: makeChrome(async () => {
                                events.push('B')
                            }),
                        })
                        assert.deepEqual([events, exitCodes], [[], []], '[前提] 前一個仍在關閉 Chrome')
                    }
                    finally {
                        openA()
                        await p
                    }
                })
                assert.deepEqual([events, exitCodes], [['A', 'B'], [0]])
                assert.deepEqual([srvA.info.started, srvB.info.started], [0, 0])
            })
        })

        it('啟動失敗（埠已被占用）→ 不留監聽', async () => {
            await H.start({ port: P_SIGNAL, chromeManager: noChrome() })
            const base = counts()
            await assert.rejects(H.start({ port: P_SIGNAL, chromeManager: noChrome() }), { code: 'EADDRINUSE' })
            assert.deepEqual(counts(), base)
        })
    })
})
