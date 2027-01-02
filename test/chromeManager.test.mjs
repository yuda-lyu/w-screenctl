import assert from 'node:assert/strict'
import fs from 'node:fs'
import { mock } from 'node:test'
import wpw from 'w-playwright'
import ChromeManager from '../src/chromeManager.mjs'
import { consoleText } from './tools/consoleText.mjs'
import './tools/denyBrowser.mjs'

// 注入 fake context，避開真 chromium。模擬 Playwright context 的關鍵介面：
//   isClosed(), pages(), close()
function fakeCtx({ url = 'http://x', closed = false, closeImpl } = {}) {
    let _closed = closed
    const ctx = {
        isClosed: () => _closed,
        pages: () => [{ url: () => url }],
        close: closeImpl || (async () => {
            _closed = true
        }),
        once: () => {},
        _setClosed: (v) => {
            _closed = v
        },
    }
    return ctx
}

describe('ChromeManager', () => {

    it('initial: isOpen=false, snapshot=closed', () => {
        const m = new ChromeManager()
        assert.equal(m.isOpen(), false)
        assert.deepEqual(m.snapshot(), { driver: 'playwright', state: 'closed' })
    })

    it('snapshot 帶 lastError 當 closed 且有錯', () => {
        const m = new ChromeManager()
        m.lastError = 'boom'
        assert.deepEqual(m.snapshot(), { driver: 'playwright', state: 'closed', lastError: 'boom' })
    })

    it('isOpen=true 時 snapshot 回 open + url + createdAt', () => {
        const m = new ChromeManager()
        m.context = fakeCtx({ url: 'http://a' })
        m.createdAt = 't0'
        assert.deepEqual(m.snapshot(), { driver: 'playwright', state: 'open', url: 'http://a', createdAt: 't0' })
    })

    it('context.isClosed()=true → snapshot 回 closed', () => {
        const m = new ChromeManager()
        m.context = fakeCtx({ closed: true })
        assert.equal(m.isOpen(), false)
        assert.equal(m.snapshot().state, 'closed')
    })

    it('snapshot 在 page.url() throw 時 fallback 為 closed', () => {
        const m = new ChromeManager()
        m.context = {
            isClosed: () => false,
            pages: () => [{
                url: () => {
                    throw new Error('page closed')
                }
            }],
        }
        assert.equal(m.snapshot().state, 'closed')
    })

    it('withPage 在非 open 拋 chromeState=closed 錯誤', async () => {
        const m = new ChromeManager()
        await assert.rejects(
            () => m.withPage(() => 1),
            (err) => err.chromeState === 'closed' && /chrome closed/.test(err.message),
        )
    })

    it('withPage 在 open 把 page 包進 { page } 傳給 fn', async () => {
        const m = new ChromeManager()
        m.context = fakeCtx({ url: 'http://x' })
        const r = await m.withPage((inst) => inst.page.url())
        assert.equal(r, 'http://x')
    })

    it('withPage pages() 為空時用 newPage 補回（對齊 reuse fallback）', async () => {
        const m = new ChromeManager()
        let newPageCalled = 0
        m.context = {
            isClosed: () => false,
            pages: () => [],
            newPage: async () => {
                newPageCalled++
                return { url: () => 'about:blank' }
            },
        }
        const r = await m.withPage((inst) => inst.page.url())
        assert.equal(newPageCalled, 1)
        assert.equal(r, 'about:blank')
    })

    it('close 在已 closed 回 { closed: false, reason: closed }', async () => {
        const m = new ChromeManager()
        const r = await m.close()
        assert.deepEqual(r, { closed: false, reason: 'closed' })
    })

    it('close 在 open 呼叫 ctx.close() 並清狀態', async () => {
        const m = new ChromeManager()
        let closeCalled = 0
        m.context = fakeCtx({
            closeImpl: async function() {
                closeCalled++
                this._setClosed(true)
            },
        })
        m.context._setClosed = function(v) {
            this._c = v; this.isClosed = () => v
        }
        m.createdAt = 't0'
        const r = await m.close()
        assert.equal(closeCalled, 1)
        assert.deepEqual(r, { closed: true })
        assert.equal(m.context, null)
        assert.equal(m.createdAt, null)
    })

    it('shutdown 後 open 立即被拒，error 帶 chromeState=closed', async () => {
        // 以替身取代 BrowserType：本案所驗之拒絕一旦失效，open 會走到啟動——未裝替身時啟動的是安裝版 Chrome
        let launches = 0
        const fake = async () => {
            launches++
            throw new Error('fake BrowserType: must not be launched')
        }
        const restore = wpw.setBrowserTypeForTest({ launch: fake, launchPersistentContext: fake })
        try {
            const m = new ChromeManager()
            await m.shutdown()
            await assert.rejects(
                () => m.open({ userDataDir: './user_data' }),
                (err) => err.chromeState === 'closed' && /shutdown_in_progress/.test(err.message),
            )
            assert.equal(launches, 0, '被拒之 open 不得走到啟動')
        }
        finally {
            restore()
        }
    })

    it('queue 序列化：lifecycle 操作排隊', async () => {
        const m = new ChromeManager()
        const log = []
        // 用 _enqueue 直接餵 task 觀察序列化（不打 chromium）
        // a 以閘門停住（舊作法：a 內 setTimeout 20 ms 製造「a 尚未完成」的時間窗）：閘門由測試放行，順序由因果決定，不依賴真實時間
        let release
        const gate = new Promise((resolve) => {
            release = resolve
        })
        const a = m._enqueue(async () => {
            log.push('a-start')
            await gate
            log.push('a-done')
            return 'A'
        })
        const b = m._enqueue(async () => {
            log.push('b-start')
            return 'B'
        })
        await new Promise((resolve) => setImmediate(resolve)) // 讓出一輪事件迴圈：所有已就緒之微任務先跑完；若 b 未被序列化，此刻必已開始
        assert.deepEqual(log, ['a-start'], 'a 未完成前 b 不得開始')
        release()
        const [ra, rb] = await Promise.all([a, b])
        assert.equal(ra, 'A')
        assert.equal(rb, 'B')
        assert.deepEqual(log, ['a-start', 'a-done', 'b-start'])
    })

    it('queue 前一個 reject 不卡後續', async () => {
        const m = new ChromeManager()
        const a = m._enqueue(async () => {
            throw new Error('boom')
        }).catch((e) => e.message)
        const b = m._enqueue(async () => 'ok')
        const [ra, rb] = await Promise.all([a, b])
        assert.equal(ra, 'boom')
        assert.equal(rb, 'ok')
    })

    // SC7（wsemi pmTimeout）：逾時錯誤之訊息格式為「<label> timeout[<N>ms]」並帶 code === 'TIMEOUT'、timeout === <N>（修前為「<label> timeout <N>ms」且無 code）
    it('_withDeadline 超時拋 timeout：訊息 "<label> timeout[<N>ms]"、code TIMEOUT、timeout 為毫秒數', async () => {
        const m = new ChromeManager()
        await assert.rejects(
            () => m._withDeadline(new Promise(() => {}), 30, 'test-op'),
            (err) => err instanceof Error && err.message === 'test-op timeout[30ms]' && err.code === 'TIMEOUT' && err.timeout === 30,
        )
    })

    it('_withDeadline：被包之 promise 自己 reject 時原樣傳出（同一個錯誤物件、非 TIMEOUT）', async () => {
        const m = new ChromeManager()
        const boom = new Error('inner boom')
        await assert.rejects(
            () => m._withDeadline(Promise.reject(boom), 100000, 'test-op'),
            (err) => err === boom && err.code !== 'TIMEOUT',
        )
    })

    it('_withDeadline：被包之值為非 promise（同步值）亦可（呼叫端傳入 page.goto 等已是 promise，此為防禦）', async () => {
        const m = new ChromeManager()
        assert.equal(await m._withDeadline('plain', 100000, 'test-op'), 'plain')
    })

    it('_withDeadline 成功路徑回值且 clearTimeout', async () => {
        const m = new ChromeManager()
        const timers = () => process.getActiveResourcesInfo().filter((x) => x === 'Timeout').length
        await new Promise((resolve) => setImmediate(resolve)) // 先讓出：mocha 於 async 案回傳 promise 後才建立其逾時計時器，前後須在同一狀態量測
        const base = timers()
        const r = await m._withDeadline(Promise.resolve('ok'), 100000, 'test-op')
        assert.equal(r, 'ok')
        assert.equal(timers(), base, '成功路徑須清掉逾時計時器（否則 100 秒的計時器撐住行程）') // 對應案名之「clearTimeout」
    })

    // ── SC8／SC9：清理寬限（TIMEOUT_CLEANUP_GRACE 30 秒）不得在底層已結束後仍留著計時器 ──
    // 修前為 Promise.race([清理, new Promise(setTimeout(resolve, 30000))])：清理一結束，30 秒計時器仍掛著（撐住行程、暫存資源），且從未被清除
    const timers = () => process.getActiveResourcesInfo().filter((x) => x === 'Timeout').length
    const quiet = async (fn) => {
        const orig = console.error
        const lines = []
        console.error = (...a) => lines.push(consoleText(a))
        try {
            return { r: await fn(), out: lines.join('\n') }
        }
        finally {
            console.error = orig
        }
    }

    it('SC9 _closeInternal：ctx.close() 立即失敗 → 記 close_failed、清狀態，且不留 30 秒寬限計時器', async () => {
        const m = new ChromeManager()
        m.context = fakeCtx({
            closeImpl: async () => {
                throw new Error('close boom')
            }
        })
        m.createdAt = 't0'
        await new Promise((resolve) => setImmediate(resolve))
        const base = timers()
        const { out } = await quiet(() => m._closeInternal())
        assert.equal(out, '[w-screenctl] context.close failed; chromium may leak { reason: \'the operation failed\' }')
        assert.equal(m.lastError, 'close_failed: the operation failed')
        assert.equal(m.context, null)
        assert.equal(m.createdAt, null)
        assert.equal(timers(), base, '寬限計時器須隨清理結束而清除（修前多留 1 個 30 秒計時器）')
    })

    it('SC8 _launch：啟動逾時（TIMEOUT 標籤）→ 晚到之 context 被關閉、錯誤原樣拋出、不留 30 秒寬限計時器', async () => {
        let closed = 0
        const ctx = {
            close: async () => {
                closed++
            }
        }
        const fake = async () => ctx
        const restore = wpw.setBrowserTypeForTest({ launch: fake, launchPersistentContext: fake })
        try {
            const m = new ChromeManager()
            // 以替身之逾時錯誤進入「啟動逾時」分支（真逾時需 20 秒）：同時帶 TIMEOUT 標籤與「launchPersistentContext timeout」字樣，修前、修後之判斷式皆認得
            const real = m._withDeadline.bind(m)
            m._withDeadline = async (p, ms, label) => {
                if (label === 'launchPersistentContext') {
                    await p // 讓替身之 launch 已完成（晚到之 context 已可被清理）
                    const e = new Error(`${label} timeout[${ms}ms]`)
                    e.code = 'TIMEOUT'
                    throw e
                }
                return real(p, ms, label)
            }
            await new Promise((resolve) => setImmediate(resolve))
            const base = timers()
            await assert.rejects(
                () => m.open({ userDataDir: 'test/_tmp/chromeManager/ud' }),
                (err) => err.code === 'TIMEOUT' && /^launchPersistentContext timeout/.test(err.message),
            )
            assert.equal(closed, 1, '逾時後才完成之 context 須被關閉（避免 Chrome 殘留）')
            assert.match(m.lastError, /^launchPersistentContext timeout/)
            assert.equal(m.context, null)
            assert.equal(timers(), base, '寬限計時器須隨清理結束而清除（修前多留 1 個 30 秒計時器）')
        }
        finally {
            restore()
            fs.rmSync('test/_tmp/chromeManager', { recursive: true, force: true })
        }
    })

    it('SC7 _launch：非本層逾時之啟動失敗（w-playwright 之固定詞彙 E_LAUNCH，無 TIMEOUT 標籤）原樣拋出、記入 lastError，不被誤判為本層逾時（行為保持）', async () => {
        // w-playwright 把底層（替身）丟出之任何啟動失敗改寫為固定詞彙 `browser launch failed`／code E_LAUNCH（底層錯誤之 code、訊息皆不外傳；
        // E_LAUNCH_TIMEOUT 只有 w-playwright 自己之啟動逾時才帶）。本層之逾時判定（code 為 TIMEOUT）不得吃到它
        const fake = async () => {
            const e = new Error('underlying launch failure')
            e.code = 'E_LAUNCH_TIMEOUT'
            throw e
        }
        const restore = wpw.setBrowserTypeForTest({ launch: fake, launchPersistentContext: fake })
        try {
            const m = new ChromeManager()
            const t0 = Date.now()
            let caught = null
            await assert.rejects(
                () => m.open({ userDataDir: 'test/_tmp/chromeManager/ud2' }),
                (err) => {
                    caught = err
                    return true
                },
            )
            assert.equal(caught.code, 'E_LAUNCH')
            assert.equal(caught.message, 'browser launch failed')
            assert.notEqual(caught.code, 'TIMEOUT')
            assert.ok(Date.now() - t0 < 10000, '不得進入 30 秒寬限等待')
            assert.equal(m.lastError, 'browser launch failed')
        }
        finally {
            restore()
            fs.rmSync('test/_tmp/chromeManager', { recursive: true, force: true })
        }
    })

    // SC7 判定依據是 code 而非訊息文字：w-playwright 會把底層啟動失敗一律改寫為 E_LAUNCH，經真實 open() 造不出「訊息含 timeout 而 code 非 TIMEOUT」之錯誤，
    // 故以覆寫 _withDeadline 之方式直接餵 _launch 兩種錯誤，兩者之訊息字樣與 code 互相錯開，使「依文字判定」之寫法必有一案轉紅
    for (const c of [
        {
            name: 'code 為 TIMEOUT 但訊息無 timeout 字樣 → 仍視為本層逾時（晚到之 context 被關閉）',
            code: 'TIMEOUT',
            message: 'deadline exceeded',
            expectClosed: 1,
            lastError: 'the operation timed out', // 不是本套件之逾時格式，不原樣對外
        },
        {
            name: '訊息含 timeout 字樣但 code 非 TIMEOUT → 不視為本層逾時（不進寬限清理，晚到之 context 不被本層關閉）',
            code: 'E_LAUNCH_TIMEOUT',
            message: 'browser launch timeout',
            expectClosed: 0,
            lastError: 'the operation timed out',
        },
    ]) {
        it(`SC7 _launch：逾時判定看 code 不看文字：${c.name}`, async () => {
            let closed = 0
            const ctx = {
                close: async () => {
                    closed++
                }
            }
            const fake = async () => ctx
            const restore = wpw.setBrowserTypeForTest({
                launch: fake,
                launchPersistentContext: fake,
            })
            try {
                const m = new ChromeManager()
                const real = m._withDeadline.bind(m)
                m._withDeadline = async (p, ms, label) => {
                    if (label === 'launchPersistentContext') {
                        await p // 替身之 launch 已完成，晚到之 context 已可被清理
                        const e = new Error(c.message)
                        e.code = c.code
                        throw e
                    }
                    return real(p, ms, label)
                }
                await assert.rejects(
                    () => m.open({ userDataDir: 'test/_tmp/chromeManager/ud3' }),
                    (err) => err.code === c.code && err.message === c.message,
                )
                // 清理為「launchP.then(close)」；等數個微任務週期，使「誤進清理分支」之寫法有機會呈現
                await new Promise((resolve) => setImmediate(resolve))
                assert.equal(closed, c.expectClosed)
                assert.equal(m.lastError, c.lastError)
                assert.equal(m.context, null)
            }
            finally {
                restore()
                fs.rmSync('test/_tmp/chromeManager', { recursive: true, force: true })
            }
        })
    }

    // ── SC7 清理寬限（waitCleanupGrace，pmTimeout 30 秒）：逾時後須「等底層真結束」才釋放生命週期鎖（避免撞 SingletonLock），
    // 最多等 30 秒；底層先結束即放行，滿 30 秒亦放行（交由 OS 回收）。以 node:test 之 mock timers 驅動 setTimeout，不實等 ──
    describe('SC7 清理寬限（等底層真結束，最多 30 秒）', () => {
        const flush = async () => {
            for (let i = 0; i < 5; i++) await new Promise((resolve) => setImmediate(resolve))
        }
        // 等條件成立（以真實時間輪詢；Date 與 setImmediate 不受 mock 影響），逾 5 秒仍不成立即失敗
        const until = async (cond, what) => {
            const t0 = Date.now()
            while (!cond()) {
                assert.ok(Date.now() - t0 < 5000, `等不到：${what}`)
                await new Promise((resolve) => setImmediate(resolve))
            }
        }
        const origConsoleError = console.error

        beforeEach(() => {
            console.error = () => {} // _closeInternal 於關閉逾時會 console.error，與本組斷言無關
        })

        afterEach(() => {
            mock.timers.reset()
            console.error = origConsoleError
        })

        it('_closeInternal：關閉逾 5 秒後續等底層真結束，底層於寬限內結束即放行（不是逾時即放行）', async () => {
            let release
            const closeP = new Promise((resolve) => {
                release = resolve
            })
            const m = new ChromeManager()
            m.context = fakeCtx({ closeImpl: () => closeP })
            mock.timers.enable({ apis: ['setTimeout'] })
            let done = false
            const p = m._closeInternal().then(() => {
                done = true
            })
            await flush()
            assert.equal(done, false, '5 秒內仍在等關閉')
            mock.timers.tick(5000)
            await flush()
            assert.equal(m.lastError, 'close_failed: context.close timeout[5000ms]')
            assert.equal(done, false, '關閉逾時後須續等底層真結束，不得立即放行')
            assert.notEqual(m.context, null, '底層未結束前不得清掉 context')
            release()
            await flush()
            assert.equal(done, true, '底層結束後即放行')
            await p
            assert.equal(m.context, null)
        })

        it('_closeInternal：底層始終不結束時，寬限滿 30 秒即放行（不永久卡住生命週期鎖）', async () => {
            const m = new ChromeManager()
            m.context = fakeCtx({ closeImpl: () => new Promise(() => {}) })
            mock.timers.enable({ apis: ['setTimeout'] })
            let done = false
            const p = m._closeInternal().then(() => {
                done = true
            })
            await flush()
            mock.timers.tick(5000)
            await flush()
            assert.equal(done, false)
            mock.timers.tick(29999)
            await flush()
            assert.equal(done, false, '寬限未滿 30 秒')
            mock.timers.tick(1)
            await flush()
            assert.equal(done, true, '寬限滿 30 秒即放行')
            await p
            assert.equal(m.context, null)
            assert.match(m.lastError, /^close_failed: /)
        })

        for (const c of [
            { name: '晚到之 context 於寬限內關閉完成 → 立即放行，照舊拋出逾時錯誤', expired: false },
            { name: '晚到之 context 始終關不掉 → 寬限滿 30 秒放行，照舊拋出逾時錯誤', expired: true },
        ]) {
            it(`_launch 逾時後之清理：${c.name}`, async () => {
                let release
                const closeP = new Promise((resolve) => {
                    release = resolve
                })
                const ctx = { close: () => closeP }
                const fake = async () => ctx
                const restore = wpw.setBrowserTypeForTest({ launch: fake, launchPersistentContext: fake })
                try {
                    const m = new ChromeManager()
                    // 替身之 launch 已完成後才模擬本層逾時；mock timers 到此才啟用，只涵蓋寬限窗口
                    let reached = false
                    m._withDeadline = async (p) => {
                        await p
                        mock.timers.enable({ apis: ['setTimeout'] })
                        reached = true
                        const e = new Error('launchPersistentContext timeout[20000ms]')
                        e.code = 'TIMEOUT'
                        throw e
                    }
                    let settled = null
                    const p = m.open({ userDataDir: 'test/_tmp/chromeManager/ud4' }).then(
                        () => {
                            settled = { ok: true }
                        },
                        (err) => {
                            settled = { ok: false, err }
                        },
                    )
                    await until(() => reached, '啟動逾時已被模擬（進入清理寬限）')
                    await flush()
                    assert.equal(settled, null, '晚到之 context 尚未關完，不得放行')
                    if (c.expired) {
                        mock.timers.tick(29999)
                        await flush()
                        assert.equal(settled, null, '寬限未滿 30 秒')
                        mock.timers.tick(1)
                    }
                    else {
                        release()
                    }
                    await flush()
                    assert.notEqual(settled, null, c.expired ? '寬限滿 30 秒應放行' : '底層結束後應放行')
                    await p
                    assert.equal(settled.ok, false)
                    assert.equal(settled.err.code, 'TIMEOUT')
                    assert.equal(settled.err.message, 'launchPersistentContext timeout[20000ms]')
                    assert.equal(m.lastError, 'launchPersistentContext timeout[20000ms]')
                    assert.equal(m.context, null)
                }
                finally {
                    restore()
                    fs.rmSync('test/_tmp/chromeManager', { recursive: true, force: true })
                }
            })
        }
    })

    // ── SC10：生命週期佇列改用 wsemi pmKeyMutex；_enqueue 保留為包裝（行為不變：同一把鎖先進先出、失敗不卡後續、各自拿到自己之結果）──
    it('SC10 _enqueue：成功與失敗交錯之 5 個任務依序執行，各自拿到自己之結果或錯誤，失敗不使後續停擺', async () => {
        const m = new ChromeManager()
        const log = []
        const task = (name, fail) => m._enqueue(async () => {
            log.push(`${name}-start`)
            await new Promise((resolve) => setImmediate(resolve))
            log.push(`${name}-end`)
            if (fail) throw new Error(`fail-${name}`)
            return `ok-${name}`
        })
        const rs = await Promise.allSettled([task('a', false), task('b', true), task('c', false), task('d', true), task('e', false)])
        assert.deepEqual(rs.map((x) => (x.status === 'fulfilled' ? x.value : x.reason.message)), ['ok-a', 'fail-b', 'ok-c', 'fail-d', 'ok-e'])
        assert.deepEqual(log, ['a-start', 'a-end', 'b-start', 'b-end', 'c-start', 'c-end', 'd-start', 'd-end', 'e-start', 'e-end'], '各任務不重疊、依進入順序')
    })

    it('SC10 _enqueue：同步拋錯之任務（非 async 函式）亦收斂為 reject，不使佇列卡住', async () => {
        const m = new ChromeManager()
        const a = m._enqueue(() => {
            throw new Error('sync boom')
        })
        const b = m._enqueue(async () => 'after')
        const [ra, rb] = await Promise.allSettled([a, b])
        assert.equal(ra.status, 'rejected')
        assert.equal(ra.reason.message, 'sync boom')
        assert.deepEqual([rb.status, rb.value], ['fulfilled', 'after'])
    })

    it('SC10 不同 ChromeManager 實例各有自己之佇列（A 之任務卡住不擋 B）', async () => {
        const A = new ChromeManager()
        const B = new ChromeManager()
        let release
        const gate = new Promise((resolve) => {
            release = resolve
        })
        const a = A._enqueue(async () => {
            await gate
            return 'A'
        })
        const b = await B._enqueue(async () => 'B')
        assert.equal(b, 'B')
        release()
        assert.equal(await a, 'A')
    })

})
