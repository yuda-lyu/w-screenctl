// api：同時執行與等候之名額、各操作之時限、到期與失敗後之補做放開，以及其選項（帳本 LANE-01、LIMIT-01、OPT-01）
//
// 直打真實 Hapi server（真 port、真 HTTP）；系統後端與 Chrome 管理器為替身，不操作桌面、不起瀏覽器。
// 同步：替身之呼叫（st.waitCalls）、請求已到達處理函數（send 之回傳）、該請求自己之 response 事件（此時操作紀錄已寫入）；
// 各請求結束之先後與送出之先後不同，故以請求編號對應，不用 test/tools/respTap.mjs 之累計數；
// 時限以 node:test 之 mock.timers 推進，不以真實時間等待。時限與名額類別之規格值見 test/tools/opStubs.mjs 之 OPS。埠：8807～8812。

import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { mock } from 'node:test'
import { fileURLToPath } from 'node:url'
import wpw from 'w-playwright'
import getOptReader from 'wsemi/src/getOptReader.mjs'
import WScreenctl from '../src/WScreenctl.mjs'
import { makeHarness } from './tools/apiHarness.mjs'
import { OPS, genStubs, opOf } from './tools/opStubs.mjs'
import { rawRequest } from './tools/rawHttp.mjs'
import { deferred, guard } from './tools/respTap.mjs'

const fdTest = path.dirname(fileURLToPath(import.meta.url))
const fdTmp = path.join(fdTest, '_tmp', 'api-lanes')

const TOKEN = 'lanes-token-0123456789abcdef'
const PORT = 8807
const PORT_2 = 8808
const PORT_OPT = 8809
const PORT_CHROME = 8810
const PORT_STOP = 8811
const PORT_EXIT = 8812

const auth = { authorization: `Bearer ${TOKEN}` }
const fail = (code, error, retry) => ({ ok: false, error, code, retry })
const BUSY = fail('BUSY', 'too many operations are waiting', 'after_1s')
const QUEUE_TIMEOUT = fail('QUEUE_TIMEOUT', 'the operation did not start in time', 'after_1s')
const STOPPING = fail('STOPPING', 'the server is stopping', 'after_1s')
const UNKNOWN = fail('UNKNOWN', 'the operation failed', 'never')
const timeoutOf = (label, ms) => fail('TIMEOUT', `${label} timeout[${ms}ms]`, 'after_1s')

const CLICK = opOf('/chrome/mouse/click')
const DRAG = opOf('/chrome/mouse/drag')
const KEY = opOf('/chrome/keyboard/key')
const SHOT = opOf('/chrome/screenshot')
const EVALUATE = opOf('/chrome/evaluate')
const SYS_CLICK = opOf('/mouse/click')

const NEVER = new Promise(() => {})
const H = makeHarness()
const flush = async () => {
    for (let i = 0; i < 5; i++) await new Promise((resolve) => setImmediate(resolve))
}

describe('api-lanes：名額、時限與補做放開', function() {
    this.timeout(30000)

    const st = genStubs()
    let nFile = 0

    // 起一個伺服器。send 於請求已進入處理函數（執行中或等候中）後回傳 { done, request }；done 為回覆
    async function start(opt = {}, port = PORT) {
        const file = path.join(fdTmp, `audit-${++nFile}.jsonl`)
        const base = { port, token: TOKEN, enableEvaluate: true, backend: st.backend, chromeManager: st.chromeManager, auditLogFile: file }
        const server = await WScreenctl(Object.defineProperties(base, Object.getOwnPropertyDescriptors(opt))) // 選項可能為存取器，不展開
        H.servers.push(server)
        const ends = new Map() // 請求編號 → 該請求之 response 事件
        let nEnd = 0
        server.events.on('response', (request) => {
            nEnd += 1
            ends.get(request.headers['x-no'])?.resolve()
        })
        const issue = () => {
            const no = String(ends.size + 1)
            ends.set(no, deferred())
            return { headers: { ...auth, 'x-no': no }, waitEnd: () => guard(ends.get(no).promise, `第 ${no} 個請求沒有結束`) }
        }
        const ask = async (op, body = op.body) => {
            const { headers, waitEnd } = issue()
            const r = await rawRequest({ port, method: op.method, path: op.path, body, headers })
            await waitEnd()
            return r
        }
        const arrived = []
        let waiters = []
        server.ext('onPreHandler', (request, h) => {
            arrived.push(request)
            const ready = waiters.filter((w) => arrived.length >= w.n)
            waiters = waiters.filter((w) => arrived.length < w.n)
            for (const w of ready) w.resolve()
            return h.continue
        })
        const waitArrive = async (n) => {
            if (arrived.length < n) await guard(new Promise((resolve) => waiters.push({ n, resolve })), `到達處理函數之請求未達 ${n} 個`)
            await flush()
        }
        return {
            server,
            waitArrive,
            nArrived: () => arrived.length,
            nEnd: () => nEnd,
            ask,
            send: async (op, body = op.body) => {
                const n = arrived.length + 1
                const done = ask(op, body)
                done.catch(() => {})
                await waitArrive(n)
                return { done, request: arrived[n - 1] }
            },
            // 送出後可由請求端中斷；leave() 於伺服器端處理完（操作紀錄已寫入）後回傳
            sendLeaving: async (op) => {
                const n = arrived.length + 1
                const { headers, waitEnd } = issue()
                const text = JSON.stringify(op.body)
                const req = http.request({ host: '127.0.0.1', port, method: op.method, path: op.path, headers: { ...headers, 'content-type': 'application/json' }, agent: false })
                req.on('error', () => {})
                req.end(text)
                await waitArrive(n)
                return { cut: () => req.destroy(), waitEnd, request: arrived[n - 1] }
            },
            entries: () => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((x) => JSON.parse(x)) : []),
        }
    }
    const result = async ({ done }) => {
        const r = await done
        return [r.status, r.json]
    }
    const useTimers = () => mock.timers.enable({ apis: ['setTimeout'] })
    const tick = async (ms) => {
        mock.timers.tick(ms)
        await flush()
    }

    before(() => {
        fs.rmSync(fdTmp, { recursive: true, force: true })
        fs.mkdirSync(fdTmp, { recursive: true })
        H.clearEnv()
        process.setMaxListeners(100)
    })
    beforeEach(() => st.reset())
    afterEach(async () => {
        mock.timers.reset()
        await H.stopAll()
    })
    after(() => {
        H.restoreEnv()
        fs.rmSync(fdTmp, { recursive: true, force: true })
    })

    // ── 名額 ──

    // 成功時對替身之完整呼叫順序
    const SEQ = {
        '/chrome/mouse/drag': ['mouse.move', 'mouse.down', 'mouse.move', 'mouse.up'],
        '/chrome/mouse/scroll': ['mouse.move', 'mouse.wheel'],
    }
    const seqOf = (op) => SEQ[op.path] || [op.stub]

    it('L1 兩個頁面拖曳同時送出 → 第一個之移、按、移、放全部做完，才開始第二個', async () => {
        const { send } = await start()
        const first = deferred()
        st.impl = () => (st.calls.length === 1 ? first.promise : flush())
        const a = await send(DRAG, { fromX: 1, fromY: 1, toX: 2, toY: 2 })
        const b = await send(DRAG, { fromX: 8, fromY: 8, toX: 9, toY: 9, button: 3 })
        first.resolve()
        assert.deepEqual([await result(a), await result(b)], [[200, { ok: true }], [200, { ok: true }]])
        assert.deepEqual(st.calls, [
            ['mouse.move', 1, 1], ['mouse.down', { button: 'left' }], ['mouse.move', 2, 2], ['mouse.up', { button: 'left' }],
            ['mouse.move', 8, 8], ['mouse.down', { button: 'right' }], ['mouse.move', 9, 9], ['mouse.up', { button: 'right' }],
        ])
    })

    for (const lane of ['pageInput', 'systemInput']) {
        it(`L2 ${lane} 之 6 條路由兩兩同時（36 組）→ 一次只執行一個，依到達順序`, async () => {
            const { send } = await start()
            const ops = OPS.filter((o) => o.lane === lane)
            assert.equal(ops.length, 6)
            for (const a of ops) {
                for (const b of ops) {
                    const label = `${a.path} 與 ${b.path}`
                    const first = deferred()
                    st.reset()
                    st.impl = () => (st.calls.length === 1 ? first.promise : undefined)
                    const ra = await send(a)
                    const rb = await send(b)
                    assert.deepEqual(st.names(), [a.stub], label)
                    first.resolve()
                    assert.deepEqual([(await ra.done).status, (await rb.done).status], [200, 200], label)
                    assert.deepEqual(st.names(), [...seqOf(a), ...seqOf(b)], label)
                }
            }
        })
    }

    it('L3 五類名額互不影響：頁面輸入執行中，其他各類不必等它；evaluate 等待一次點擊時，點擊照常執行', async () => {
        const { send, ask } = await start()
        const held = deferred()
        st.impl = (name) => (name === 'mouse.click' ? held.promise : undefined)
        const click = await send(CLICK)
        for (const op of [EVALUATE, SHOT, opOf('/chrome/navigate'), SYS_CLICK, opOf('/screenshot'), opOf('/chrome/open'), opOf('/chrome', 'DELETE')]) {
            assert.equal((await ask(op)).status, 200, op.path)
        }
        held.resolve()
        assert.equal((await click.done).status, 200)

        const clicked = deferred()
        st.impl = (name) => {
            if (name === 'mouse.click') clicked.resolve('clicked')
            return name === 'page.evaluate' ? clicked.promise : undefined
        }
        const ev = await send(EVALUATE)
        assert.equal((await ask(CLICK)).status, 200)
        assert.deepEqual(await result(ev), [200, { ok: true, result: 'clicked' }])
    })

    // 每類名額之占用者：該類於 OPS 之第一條
    const LANES = [...new Set(OPS.map((o) => o.lane))]
    const holderOf = (lane) => OPS.find((o) => o.lane === lane)
    const stubsOf = (lanes) => lanes.map((lane) => holderOf(lane).stub)
    // 只讀狀態而不需名額之路由
    const FREE = [{ method: 'GET', path: '/health' }, { method: 'GET', path: '/chrome' }]

    it('L3 OPS 與實際註冊之路由一致：18 條須經名額者加上 2 條不需名額者，恰為全部路由；類別恰為五類', async () => {
        const { server } = await start()
        const keys = (list) => list.map((r) => `${r.method.toUpperCase()} ${r.path}`).sort()
        assert.deepEqual(keys([...OPS, ...FREE]), keys(server.table()))
        assert.deepEqual([...LANES].sort(), ['lifecycle', 'page', 'pageInput', 'systemInput', 'systemScreenshot'])
    })

    it('L3 逐條（18 條）：占滿其所屬名額時等候，占滿其他四類時照常執行；不需名額者於五類皆占滿時照常回覆', async () => {
        const { send, ask } = await start({ maxConcurrent: 1 })
        // 占滿指定之各類：各送一條而扣住；回傳放行函數
        const occupy = async (lanes) => {
            const held = deferred()
            st.reset()
            st.impl = () => (st.calls.length <= lanes.length ? held.promise : undefined)
            const runs = []
            for (const lane of lanes) runs.push(await send(holderOf(lane)))
            assert.deepEqual(st.names(), stubsOf(lanes), '各類之占用者皆在執行')
            return async () => {
                held.resolve()
                for (const r of runs) assert.equal((await r.done).status, 200)
            }
        }
        for (const op of OPS) {
            const label = `${op.method} ${op.path}`
            const own = [op.lane]
            const freeOwn = await occupy(own)
            const waited = await send(op)
            assert.deepEqual(st.names(), stubsOf(own), `${label}：占滿其所屬名額時須等候`)
            await freeOwn()
            assert.equal((await waited.done).status, 200, label)
            assert.deepEqual(st.names(), [...stubsOf(own), ...seqOf(op)], label)

            const others = LANES.filter((lane) => lane !== op.lane)
            const freeOthers = await occupy(others)
            const passed = await send(op)
            assert.equal(st.names()[others.length], op.stub, `${label}：占滿其他四類時須照常執行`)
            assert.equal((await passed.done).status, 200, label)
            assert.deepEqual(st.names(), [...stubsOf(others), ...seqOf(op)], label)
            await freeOthers()
        }
        const freeAll = await occupy(LANES)
        for (const op of FREE) assert.equal((await ask(op)).status, 200, op.path)
        await freeAll()
    })

    it('L4 maxConcurrent:2 時同時送 5 個頁面截圖 → 同時執行數最大為 2，全部 200', async () => {
        const { ask, waitArrive } = await start({ maxConcurrent: 2 })
        let nRun = 0
        let nMax = 0
        const held = deferred()
        st.impl = async () => {
            nRun += 1
            nMax = Math.max(nMax, nRun)
            await held.promise
            await flush()
            nRun -= 1
        }
        const all = Promise.all(Array.from({ length: 5 }, () => ask(SHOT)))
        await waitArrive(5)
        assert.equal(st.calls.length, 2)
        held.resolve()
        assert.deepEqual((await all).map((r) => r.status), [200, 200, 200, 200, 200])
        assert.deepEqual([st.calls.length, nMax], [5, 2])
    })

    it('L4 頁面截圖、導頁、evaluate 合計受 maxConcurrent 限制：三種混合送出 9 個 → 同時執行者至多 3 個，全部 200', async () => {
        const { send } = await start({ maxConcurrent: 3 })
        const ops = Array.from({ length: 3 }, () => OPS.filter((o) => o.lane === 'page')).flat()
        assert.equal(ops.length, 9)
        let nRun = 0
        let nMax = 0
        const held = deferred()
        st.impl = async () => {
            nRun += 1
            nMax = Math.max(nMax, nRun)
            await held.promise
            await flush()
            nRun -= 1
        }
        const all = []
        for (const op of ops) all.push(await send(op))
        assert.equal(nRun, 3)
        held.resolve()
        for (const r of all) assert.equal((await r.done).status, 200)
        assert.deepEqual([st.calls.length, nMax], [9, 3])
    })

    it('L4 POST /chrome/open 執行中送 DELETE /chrome → 等候，開啟做完才關閉', async () => {
        const { send } = await start()
        const held = deferred()
        st.impl = (name) => (name === 'open' ? held.promise : undefined)
        const a = await send(opOf('/chrome/open'))
        const b = await send(opOf('/chrome', 'DELETE'))
        assert.deepEqual(st.names(), ['open'])
        held.resolve()
        assert.deepEqual([(await a.done).status, (await b.done).status], [200, 200])
        assert.deepEqual(st.names(), ['open', 'close'])
    })

    it('L4 其餘四類各一次只執行一個，不受 maxConcurrent 影響', async () => {
        const { send } = await start({ maxConcurrent: 5 })
        for (const p of ['/chrome/open', '/chrome/mouse/click', '/mouse/click', '/screenshot']) {
            const held = deferred()
            st.reset()
            st.impl = () => held.promise
            const a = await send(opOf(p))
            const b = await send(opOf(p))
            assert.equal(st.calls.length, 1, p)
            held.resolve()
            assert.deepEqual([(await a.done).status, (await b.done).status, st.calls.length], [200, 200, 2], p)
        }
    })

    it('L5 maxQueue:1，同一類送 3 個 → 第 3 個立即 503 BUSY，只執行 2 個（五類各一）', async () => {
        const { send, ask } = await start({ maxConcurrent: 1, maxQueue: 1 })
        for (const p of ['/chrome/open', '/chrome/mouse/click', '/chrome/screenshot', '/mouse/click', '/screenshot']) {
            const held = deferred()
            st.reset()
            st.impl = () => held.promise
            const a = await send(opOf(p))
            const b = await send(opOf(p))
            const { r } = await H.captureConsole(() => ask(opOf(p)))
            assert.deepEqual([r.status, r.json], [503, BUSY], p)
            held.resolve()
            assert.deepEqual([(await a.done).status, (await b.done).status, st.calls.length], [200, 200, 2], p)
        }
    })

    it('L6 maxQueue:0 → 有名額即執行；沒有名額立即 503 BUSY', async () => {
        const { send, ask } = await start({ maxQueue: 0 })
        const held = deferred()
        st.impl = () => held.promise
        const a = await send(CLICK)
        const { r } = await H.captureConsole(() => ask(CLICK))
        assert.deepEqual([r.status, r.json], [503, BUSY])
        held.resolve()
        assert.equal((await a.done).status, 200)
        assert.equal((await ask(CLICK)).status, 200)
        assert.equal(st.calls.length, 2)
    })

    it('L7 等候逾時 → 503 QUEUE_TIMEOUT 且不執行；前一個結束後之新請求可執行；ms 含等候', async () => {
        const { send, ask, entries } = await start({ queueTimeoutMs: 40 })
        const held = deferred()
        st.impl = () => held.promise
        const a = await send(CLICK)
        const { r } = await H.captureConsole(() => ask(CLICK))
        assert.deepEqual([r.status, r.json], [503, QUEUE_TIMEOUT])
        assert.equal(st.calls.length, 1)
        held.resolve()
        assert.equal((await a.done).status, 200)
        assert.equal((await ask(CLICK)).status, 200)
        assert.equal(st.calls.length, 2)
        const [late] = entries()
        assert.deepEqual([late.status, late.ok, late.code, late.params], [503, false, 'QUEUE_TIMEOUT', { x: 1, y: 2, button: 1 }])
        assert.ok(late.ms >= 30, `ms=${late.ms}`)
    })

    it('L8 等候中請求端中斷連線 → 該操作不執行、位置讓出；操作紀錄一筆 499 ABORTED（有 params）；主控台 0 則', async () => {
        const { send, sendLeaving, entries } = await start({ maxQueue: 1 })
        const held = deferred()
        st.impl = () => held.promise
        const { calls } = await H.captureConsole(async () => {
            const a = await send(CLICK, { x: 1, y: 1 })
            const gone = await sendLeaving({ ...CLICK, body: { x: 2, y: 2 } })
            gone.cut()
            await gone.waitEnd()
            const c = await send(CLICK, { x: 3, y: 3 }) // 位置未讓出者會得 BUSY
            held.resolve()
            assert.deepEqual([(await a.done).status, (await c.done).status], [200, 200])
            await flush()
        })
        assert.deepEqual(st.calls.map((c) => c.slice(1, 3)), [[1, 1], [3, 3]])
        assert.deepEqual(calls, [])
        const got = entries().filter((e) => e.params.x === 2)
        assert.deepEqual(got.map((e) => [e.status, e.ok, e.code, e.denied, e.params]), [[499, false, 'ABORTED', undefined, { x: 2, y: 2, button: 1 }]])
    })

    it('L9 執行中請求端中斷連線 → 操作做完；操作紀錄各一筆，status 為 499、ok 與 code 為操作自己之結果', async () => {
        const { sendLeaving, entries } = await start()
        await H.captureConsole(async () => {
            for (const err of [null, new Error('x')]) {
                const held = deferred()
                st.reset()
                st.impl = () => held.promise.then(() => (err ? Promise.reject(err) : undefined))
                const gone = await sendLeaving(DRAG)
                gone.cut()
                await guard(new Promise((resolve) => {
                    if (!gone.request.active()) resolve()
                    else gone.request.raw.res.once('close', resolve)
                }), '伺服器端未察覺中斷')
                held.resolve()
                await gone.waitEnd()
                await flush()
                assert.deepEqual(st.names(), err ? ['mouse.move'] : seqOf(DRAG))
            }
        })
        assert.deepEqual(entries().map((e) => [e.path, e.status, e.ok, e.code]), [
            ['/chrome/mouse/drag', 499, true, undefined],
            ['/chrome/mouse/drag', 499, false, 'UNKNOWN'],
        ])
    })

    it('L10 前一個失敗、同步拋錯、逾時 → 名額皆讓出，下一個照常執行', async () => {
        const { send } = await start({ queueTimeoutMs: 200000 }) // 大於各操作之時限，等候者不會先逾時
        const boom = () => {
            throw new Error('sync')
        }
        const list = [['失敗', () => Promise.reject(new Error('x')), 500], ['同步拋錯', boom, 500], ['逾時', () => NEVER, 504]]
        for (const op of [CLICK, SHOT, SYS_CLICK, opOf('/screenshot'), opOf('/chrome/open')]) {
            for (const [label, act, status] of list) {
                const held = deferred()
                st.reset()
                st.impl = () => (st.calls.length === 1 ? held.promise.then(act) : undefined)
                useTimers()
                const { r } = await H.captureConsole(async () => {
                    const a = await send(op)
                    const b = await send(op)
                    held.resolve()
                    await flush()
                    if (status === 504) await tick(op.ms)
                    return [(await a.done).status, (await b.done).status]
                })
                mock.timers.reset()
                assert.deepEqual([r, st.calls.length], [[status, 200], 2], `${op.path} ${label}`)
            }
        }
    })

    it('L11 五類各有執行中 1 個、等候 1 個時停止 → 各類之等候者立即 503 STOPPING 且不執行，執行中者做完；停止不必等滿 timeout', async () => {
        const { server, send } = await start({ maxConcurrent: 1 }, PORT_STOP)
        const held = deferred()
        st.impl = () => held.promise
        const running = []
        const waiting = []
        for (const lane of LANES) {
            running.push(await send(holderOf(lane)))
            waiting.push(await send(holderOf(lane)))
        }
        let isStopped = false
        const stopped = server.stop({ timeout: 60000 }).then(() => {
            isStopped = true
        })
        try {
            await H.captureConsole(async () => {
                for (const [i, w] of waiting.entries()) assert.deepEqual(await result(w), [503, STOPPING], LANES[i])
            })
            assert.equal(isStopped, false)
        }
        finally {
            held.resolve() // 斷言失敗時亦放行，停止才不必等滿 timeout
        }
        for (const [i, a] of running.entries()) assert.equal((await a.done).status, 200, LANES[i])
        await guard(stopped, '停止未完成')
        assert.deepEqual(st.names(), stubsOf(LANES))
    })

    it('停止後再啟動同一個 server → 五類之操作皆照常（執行與等候皆重新開放）', async () => {
        const { server, send, ask } = await start({ maxConcurrent: 1 }, PORT_STOP)
        for (const lane of LANES) assert.equal((await ask(holderOf(lane))).status, 200, lane)
        await server.stop({ timeout: 1000 })
        await server.start()
        const held = deferred()
        st.reset()
        st.impl = () => held.promise
        const all = []
        for (const lane of LANES) all.push([lane, await send(holderOf(lane))], [lane, await send(holderOf(lane))])
        assert.deepEqual(st.names(), stubsOf(LANES))
        held.resolve()
        for (const [lane, r] of all) assert.equal((await r.done).status, 200, lane)
        assert.equal(st.calls.length, LANES.length * 2)
    })

    it('L12 兩個實例各有自己之名額', async () => {
        const one = await start({ maxQueue: 0 })
        const two = await start({ maxQueue: 0 }, PORT_2)
        const held = deferred()
        st.impl = () => held.promise
        const a = await one.send(CLICK)
        const b = await two.send(CLICK)
        assert.equal(st.calls.length, 2)
        held.resolve()
        assert.deepEqual([(await a.done).status, (await b.done).status], [200, 200])
    })

    // 停止程序最後呼叫 process.exit：以替身記下離開碼（回傳值）。
    // 還原之前必先放開被扣住之操作並等停止程序結束：否則案子失敗時，停止程序於還原之後才呼叫真的 process.exit(0)，
    // 測試行程就此結束，沒有失敗摘要而離開碼為 0。停止程序永不結束者不還原（由 mocha 之時限判失敗）
    async function withExit(server, release, fun) {
        const exit = process.exit
        const codes = []
        let down = Promise.resolve()
        process.exit = (code) => codes.push(code)
        try {
            await fun(() => {
                down = server.gracefulShutdown()
                return down
            })
        }
        finally {
            release()
            await down.catch(() => {})
            process.exit = exit
        }
        return codes
    }

    it('L13 有執行中與等候中之操作時呼叫 gracefulShutdown → 當下即開始關閉 Chrome；關閉期間等候者與新送之操作皆 503 STOPPING 且不執行，執行中者做完，/health 照常回覆', async () => {
        const { server, send, ask } = await start({}, PORT_EXIT)
        const held = deferred() // 執行中之操作
        const closed = deferred() // chromeManager.shutdown()
        st.impl = (name) => (name === 'shutdown' ? closed.promise : held.promise)
        const release = () => {
            held.resolve()
            closed.resolve()
        }
        const codes = await withExit(server, release, (begin) => H.captureConsole(async () => {
            const running = [await send(SYS_CLICK), await send(opOf('/chrome/open'))]
            const waiting = [await send(SYS_CLICK), await send(opOf('/chrome/open'))]
            assert.deepEqual(st.names(), ['backend.mouseClick', 'open'])
            let isDown = false
            const down = begin()
            down.then(() => {
                isDown = true
            })
            const names = ['backend.mouseClick', 'open', 'shutdown']
            assert.deepEqual(st.names(), names, '呼叫當下即開始關閉 Chrome，不等執行中者')

            // 關閉 Chrome 期間
            for (const w of waiting) assert.deepEqual(await result(w), [503, STOPPING], w.request.path)
            for (const op of LANES.map(holderOf)) {
                const r = await ask(op)
                assert.deepEqual([r.status, r.json], [503, STOPPING], op.path)
            }
            for (const op of FREE) assert.equal((await ask(op)).status, 200, op.path)
            assert.deepEqual(st.names(), names, '等候者與新送者皆未執行')
            held.resolve()
            for (const w of running) assert.equal((await w.done).status, 200, w.request.path)
            assert.equal(isDown, false, 'Chrome 尚未關完，停止程序尚未結束')

            closed.resolve()
            await guard(down, '停止程序未完成')
            assert.deepEqual(st.names(), names)
        }))
        assert.deepEqual(codes, [0])
    })

    // ── 時限 ──

    it('T1 18 條操作路由之替身永不結束 → 各於其時限得 504（全文），之前 1 毫秒尚未回覆', async () => {
        const { send } = await start()
        assert.equal(OPS.length, 18)
        useTimers()
        for (const op of OPS) {
            st.reset()
            st.impl = (name) => (/\.up$/.test(name) ? undefined : NEVER)
            const { r } = await H.captureConsole(async () => {
                const a = await send(op)
                await tick(op.ms - 1)
                assert.equal(a.request.app.opResult, undefined, op.path)
                await tick(1)
                return result(a)
            })
            assert.deepEqual(r, [504, timeoutOf(op.name, op.ms)], op.path)
            assert.equal(st.calls[0][0], op.stub, op.path)
        }
    })

    it('T2 時限前 1 毫秒完成者 → 200', async () => {
        const { send } = await start()
        useTimers()
        for (const op of OPS) {
            const held = deferred()
            st.reset()
            st.impl = () => (st.calls.length === 1 ? held.promise : undefined)
            const a = await send(op)
            await tick(op.ms - 1)
            held.resolve()
            assert.equal((await a.done).status, 200, op.path)
        }
    })

    // 兩個頁面拖曳，第一個停住而到期：第 1 個座標 1→2，第 2 個座標 8→9
    const A = { fromX: 1, fromY: 1, toX: 2, toY: 2 }
    const B = { fromX: 8, fromY: 8, toX: 9, toY: 9, button: 3 }
    const LEFT = { button: 'left' }
    const RIGHT = { button: 'right' }

    for (const [label, nStuck, head] of [
        ['停在按下', 2, [['mouse.move', 1, 1], ['mouse.down', LEFT]]],
        ['停在第 2 次移動', 3, [['mouse.move', 1, 1], ['mouse.down', LEFT], ['mouse.move', 2, 2]]],
    ]) {
        it(`T3 拖曳到期（${label}），另一個拖曳在等候 → 到期當下補做放開，放開結束才回 504 並讓出名額；停住之動作事後完成亦不再有任何呼叫`, async () => {
            const { send } = await start()
            const stuck = deferred() // 第 1 個停住之動作
            const up = deferred() // 第 1 個之補做放開
            const second = deferred() // 第 2 個按下之後之移動
            const nUp = nStuck + 1
            st.impl = () => {
                const n = st.calls.length
                if (n === nStuck) return stuck.promise
                if (n === nUp) return up.promise
                return n === nUp + 3 ? second.promise : undefined
            }
            useTimers()
            await H.captureConsole(async () => {
                const a = await send(DRAG, A)
                const b = await send(DRAG, B)
                assert.deepEqual(st.calls, head)
                await tick(DRAG.ms)
                assert.deepEqual(st.calls, [...head, ['mouse.up', LEFT]], '到期當下即放開，第 2 個尚未開始')
                assert.equal(a.request.app.opResult, undefined, '放開結束之前不回覆')
                up.resolve()
                assert.deepEqual(await result(a), [504, timeoutOf('chrome/mouse/drag', 10000)])
                await st.waitCalls(nUp + 3)
                stuck.resolve()
                await flush()
                const want = [...head, ['mouse.up', LEFT], ['mouse.move', 8, 8], ['mouse.down', RIGHT], ['mouse.move', 9, 9]]
                assert.deepEqual(st.calls, want, '第 2 個按下後，沒有第 1 個之任何呼叫')
                second.resolve()
                assert.deepEqual(await result(b), [200, { ok: true }])
                assert.deepEqual(st.calls, [...want, ['mouse.up', RIGHT]])
            })
        })
    }

    it('T3 到期後不做下一步：拖曳停在第 1 次移動 → 不按下、不放開；捲動停在移動 → 不捲動', async () => {
        const { send } = await start()
        useTimers()
        for (const op of [DRAG, opOf('/chrome/mouse/scroll')]) {
            const stuck = deferred()
            st.reset()
            st.impl = () => stuck.promise
            const { r } = await H.captureConsole(async () => {
                const a = await send(op)
                await tick(op.ms)
                return a.done
            })
            stuck.resolve()
            await flush()
            assert.deepEqual([r.status, st.names()], [504, ['mouse.move']], op.path)
        }
    })

    it('T5 newPage() 永不結束（新開、重用、頁面操作三處）→ 5 秒後 504 TIMEOUT；其後 DELETE /chrome 可執行', async () => {
        let nNew = 0
        let onNew = () => {}
        let isClosed = false
        const restore = wpw.setBrowserTypeForTest({
            launch: () => Promise.reject(new Error('unused')),
            launchPersistentContext: async () => ({
                isClosed: () => isClosed,
                pages: () => [],
                newPage: () => {
                    nNew += 1
                    onNew()
                    return NEVER
                },
                once: () => {},
                close: async () => {
                    isClosed = true
                },
            }),
        })
        try {
            const { send, ask } = await start({ chromeManager: undefined, fdUserData: path.join(fdTmp, 'profile') }, PORT_CHROME)
            useTimers()
            await H.captureConsole(async () => {
                for (const op of [opOf('/chrome/open'), opOf('/chrome/open'), CLICK]) {
                    const called = deferred()
                    onNew = called.resolve
                    const a = await send(op)
                    await guard(called.promise, `newPage 未被呼叫：${op.path}`)
                    await flush()
                    await tick(4999)
                    assert.equal(a.request.app.opResult, undefined, op.path)
                    await tick(1)
                    assert.deepEqual(await result(a), [504, timeoutOf('context.newPage', 5000)], op.path)
                }
            })
            assert.equal(nNew, 3)
            const r = await ask(opOf('/chrome', 'DELETE'))
            assert.deepEqual([r.status, r.json], [200, { ok: true, closed: true }])
        }
        finally {
            restore()
        }
    })

    it('T7 補做之放開也永不完成 → 到期後 2000 毫秒回 504（文字仍為原本之時限），其後另一個拖曳照常執行', async () => {
        const { send } = await start()
        st.impl = () => ([2, 3].includes(st.calls.length) ? NEVER : undefined)
        useTimers()
        await H.captureConsole(async () => {
            const a = await send(DRAG, A)
            const b = await send(DRAG, B)
            await tick(DRAG.ms)
            assert.deepEqual(st.names(), ['mouse.move', 'mouse.down', 'mouse.up'])
            await tick(1999)
            assert.deepEqual([a.request.app.opResult, st.calls.length], [undefined, 3])
            await tick(1)
            assert.deepEqual(await result(a), [504, timeoutOf('chrome/mouse/drag', 10000)])
            assert.deepEqual(await result(b), [200, { ok: true }])
        })
        assert.deepEqual(st.names(), ['mouse.move', 'mouse.down', 'mouse.up', ...seqOf(DRAG)])
    })

    it('T4 系統級輸入文字交給後端之 isLate()：到期前為 false，到期後為 true（分段送出者據以停止）', async () => {
        const { send } = await start()
        const op = opOf('/keyboard/type')
        st.impl = () => NEVER
        useTimers()
        await H.captureConsole(async () => {
            const a = await send(op)
            const [name, text, { isLate }] = st.calls[0]
            assert.deepEqual([name, text], ['backend.keyboardType', 'abc'])
            await tick(op.ms - 1)
            assert.equal(isLate(), false)
            await tick(1)
            assert.deepEqual(await result(a), [504, timeoutOf(op.name, op.ms)])
            assert.equal(isLate(), true)
        })
    })

    // 截圖、導頁各有較短之內部時限：由 Playwright 先中止該動作，整體時限只作後備（帳本 LIMIT-01）
    it('T8 頁面操作交給 Playwright 之引數：內部時限（截圖 5 秒、導頁 15 秒）、按鍵代號、捲動方向與距離（每單位 100）', async () => {
        const { ask } = await start()
        const at = { x: 5, y: 6 }
        const scroll = (direction, dx, dy) => ['/chrome/mouse/scroll', { ...at, direction, amount: 2 }, [['mouse.move', 5, 6], ['mouse.wheel', dx, dy]]]
        const click = (button, name) => ['/chrome/mouse/click', { ...at, button }, [['mouse.click', 5, 6, { button: name }]]]
        for (const [path, body, calls] of [
            ['/chrome/screenshot', undefined, [['page.screenshot', { fullPage: false, timeout: 5000 }]]],
            ['/chrome/navigate', { url: 'https://example.com/' }, [['page.goto', 'https://example.com/', { waitUntil: 'commit', timeout: 15000 }]]],
            click(1, 'left'),
            click(2, 'middle'),
            click(3, 'right'),
            scroll('up', 0, -200),
            scroll('down', 0, 200),
            scroll('left', -200, 0),
            scroll('right', 200, 0),
        ]) {
            st.reset()
            const label = JSON.stringify([path, body])
            assert.equal((await ask(opOf(path), body)).status, 200, label)
            assert.deepEqual(st.calls, calls, label)
        }
    })

    it('捲動之移動、滾輪各自失敗 → 回覆為該失敗；移動失敗者不滾動', async () => {
        const { ask } = await start()
        for (const [nFail, names] of [[1, ['mouse.move']], [2, ['mouse.move', 'mouse.wheel']]]) {
            st.reset()
            st.impl = () => (st.calls.length === nFail ? Promise.reject(new Error('step failed')) : undefined)
            const { r } = await H.captureConsole(() => ask(opOf('/chrome/mouse/scroll')))
            assert.deepEqual([r.status, r.json], [500, UNKNOWN], names.join())
            assert.deepEqual(st.names(), names)
        }
    })

    // ── 失敗後之補做放開 ──

    // 原本之失敗得 504 固定文字，補做自己之失敗則為 500：兩者可由回覆分辨
    const FIRST = () => Promise.reject(Object.assign(new Error('mouse.x: Timeout 1ms exceeded.'), { name: 'TimeoutError' }))
    const FIRST_REPLY = [504, fail('TIMEOUT', 'the operation timed out', 'after_1s')]
    const OTHER = () => Promise.reject(new Error('release failed'))

    it('S1 拖曳之按下、第 2 次移動、放開各自失敗 → 補做放開 1 次；回覆為原本之失敗（補做亦失敗者相同）', async () => {
        const { ask } = await start()
        const list = [[2, ['mouse.move', 'mouse.down', 'mouse.up']], [3, ['mouse.move', 'mouse.down', 'mouse.move', 'mouse.up']], [4, ['mouse.move', 'mouse.down', 'mouse.move', 'mouse.up', 'mouse.up']]]
        for (const [nFail, names] of list) {
            for (const release of [() => undefined, OTHER]) {
                st.reset()
                st.impl = () => (st.calls.length === nFail ? FIRST() : st.calls.length > nFail ? release() : undefined)
                const { r } = await H.captureConsole(() => ask(DRAG, B))
                assert.deepEqual([r.status, r.json], FIRST_REPLY)
                assert.deepEqual(st.names(), names)
                assert.deepEqual(st.calls.at(-1), ['mouse.up', RIGHT], '放開所按之同一個鍵')
            }
        }
        // 第 1 次移動失敗：尚未按下，不放開
        st.reset()
        st.impl = FIRST
        await H.captureConsole(() => ask(DRAG, B))
        assert.deepEqual(st.names(), ['mouse.move'])
    })

    it('S2 組合鍵失敗、到期 → 依所送之各鍵依序逐一放開，遇第一個失敗即停；回覆為原本之失敗；等候者於放開結束後才開始', async () => {
        const { send } = await start()
        const upsOf = (...keys) => keys.map((k) => ['keyboard.up', k])
        const list = [
            ['失敗', 'Control+a', FIRST, () => undefined, FIRST_REPLY, upsOf('Control', 'a')],
            ['放開亦失敗', 'Control+a', FIRST, OTHER, FIRST_REPLY, upsOf('Control')],
            ['到期', 'Shift+Control++', () => NEVER, () => undefined, [504, timeoutOf('chrome/keyboard/key', 10000)], upsOf('Shift', 'Control', '+')],
        ]
        useTimers()
        for (const [label, keys, press, release, reply, ups] of list) {
            const start1 = deferred()
            const up1 = deferred()
            st.reset()
            st.impl = (name) => {
                if (name === 'keyboard.press') return start1.promise.then(press)
                return name === 'keyboard.up' ? up1.promise.then(release) : undefined
            }
            await H.captureConsole(async () => {
                const a = await send(KEY, { keys })
                const b = await send(CLICK)
                start1.resolve()
                await flush()
                if (label === '到期') await tick(KEY.ms)
                assert.deepEqual(st.calls, [['keyboard.press', keys], ups[0]], `${label}：前一鍵放開之前不送下一鍵`)
                assert.equal(a.request.app.opResult, undefined, label)
                up1.resolve()
                assert.deepEqual(await result(a), reply, label)
                assert.equal((await b.done).status, 200, label)
            })
            assert.deepEqual(st.calls.slice(0, -1), [['keyboard.press', keys], ...ups], label)
            assert.equal(st.names().at(-1), 'mouse.click', label)
        }
    })

    it('S2 逐鍵放開停在第一鍵 → 滿 2000 毫秒即回覆並讓出名額；停住之放開事後完成，不再放開其餘各鍵（不影響下一個操作）', async () => {
        const { send } = await start()
        const stuck = deferred()
        st.impl = (name) => ({ 'keyboard.press': FIRST, 'keyboard.up': () => stuck.promise }[name]?.())
        useTimers()
        await H.captureConsole(async () => {
            const a = await send(KEY, { keys: 'Control+a' })
            const b = await send(CLICK)
            await tick(1999)
            assert.deepEqual([a.request.app.opResult, st.names()], [undefined, ['keyboard.press', 'keyboard.up']])
            await tick(1)
            assert.deepEqual(await result(a), FIRST_REPLY)
            assert.equal((await b.done).status, 200)
            stuck.resolve()
            await flush()
        })
        assert.deepEqual(st.names(), ['keyboard.press', 'keyboard.up', 'mouse.click'])
    })

    // 與 Playwright 之 page.keyboard 等價之記錄替身（帳本 LIMIT-01，升級 w-playwright 時須重查）：
    // press 依序按下各鍵再反序放開；不認得之鍵名於按下、放開時皆拋錯，頁面收不到該事件；中途失敗者，已按下之鍵不自行放開。
    // tokens 為 keys 切成之各鍵，由各案明給，不在此重寫切法
    function genKeyboard(tokens) {
        const known = new Set(['a', 'Enter', 'Shift', 'Control', 'ControlRight'])
        const events = [] // 頁面實際收到之事件
        const held = new Set() // 仍按住之鍵
        const act = (type, api, key) => {
            if (!known.has(key)) throw new Error(`keyboard.${api}: Unknown key: "${key}"`)
            events.push(`${type} ${key}`)
            if (type === 'keydown') held.add(key)
            else held.delete(key)
        }
        return {
            events,
            held,
            press: async () => {
                for (const key of tokens) act('keydown', 'press', key)
                for (const key of [...tokens].reverse()) act('keyup', 'press', key)
            },
            up: async (key) => act('keyup', 'up', key),
        }
    }

    it('S3 組合鍵之某一鍵不認得 → 400；已按下之各鍵（不限修飾鍵）皆放開，沒有按下之鍵不送 keyup', async () => {
        let keyboard = null
        const { ask } = await start({ chromeManager: { ...st.chromeManager, withPage: (f) => f({ page: { keyboard } }) } })
        const BAD_KEY = [400, fail('VALIDATION', '"keys" has an unknown key name', 'never')]
        for (const [keys, tokens, reply, events] of [
            ['a+abc', ['a', 'abc'], BAD_KEY, ['keydown a', 'keyup a']],
            ['Shift+a+abc', ['Shift', 'a', 'abc'], BAD_KEY, ['keydown Shift', 'keydown a', 'keyup Shift', 'keyup a']],
            ['ControlRight+abc', ['ControlRight', 'abc'], BAD_KEY, ['keydown ControlRight', 'keyup ControlRight']],
            ['Control+abc', ['Control', 'abc'], BAD_KEY, ['keydown Control', 'keyup Control']],
            ['Control+abc+a', ['Control', 'abc', 'a'], BAD_KEY, ['keydown Control', 'keyup Control']], // 排在其後之 a 從未按下
            ['Enterr', ['Enterr'], BAD_KEY, []],
            ['Control+a', ['Control', 'a'], [200, { ok: true }], ['keydown Control', 'keydown a', 'keyup a', 'keyup Control']], // 成功者不另放開
        ]) {
            keyboard = genKeyboard(tokens)
            const { r } = await H.captureConsole(() => ask(KEY, { keys }))
            assert.deepEqual([r.status, r.json], reply, keys)
            assert.deepEqual([keyboard.events, [...keyboard.held]], [events, []], keys)
        }
    })

    // ── 選項 ──

    // 行為斷言三個預設：10 個執行、50 個等候、第 61 個 BUSY、等候 60000 毫秒逾時
    async function assertDefaults(opt, label) {
        const { server, send, ask, waitArrive, nArrived, nEnd } = await start(opt, PORT_OPT)
        const held = deferred()
        st.reset()
        st.impl = () => held.promise
        useTimers()
        await H.captureConsole(async () => {
            const n = nArrived() + 60
            const all = Array.from({ length: 60 }, () => ask(SHOT))
            await waitArrive(n)
            assert.equal(st.calls.length, 10, `${label}：maxConcurrent`)
            const over = await send(SHOT)
            assert.deepEqual(await result(over), [503, BUSY], `${label}：maxQueue`)
            assert.equal(nEnd(), 1, `${label}：其餘 60 個皆未結束`)
            await tick(9999) // 執行中者之時限為 10000
            held.resolve() // 名額陸續讓出，等候者全部開始
            const rs = await Promise.all(all)
            assert.ok(rs.every((r) => r.status === 200), `${label}：等候者`)

            // 等候時限：以一次只執行一個之系統截圖（時限 30000）無法撐到 60000，改用 Chrome 開關（時限 120000）
            const busy = deferred()
            st.impl = () => busy.promise
            const a = await send(opOf('/chrome/open'))
            const b = await send(opOf('/chrome/open'))
            await tick(59999)
            assert.equal(b.request.app.opResult, undefined, `${label}：queueTimeoutMs`)
            await tick(1)
            assert.deepEqual(await result(b), [503, QUEUE_TIMEOUT], `${label}：queueTimeoutMs`)
            busy.resolve()
            assert.equal((await a.done).status, 200)
        })
        mock.timers.reset()
        await H.stop(server)
    }

    const NAMES = ['maxConcurrent', 'maxQueue', 'queueTimeoutMs']
    const HINTS = {
        maxConcurrent: '[w-screenctl] invalid opt.maxConcurrent: must be an integer from 1 to 4294967295, using default 10',
        maxQueue: '[w-screenctl] invalid opt.maxQueue: must be an integer from 0 to 4294967295, using default 50',
        queueTimeoutMs: '[w-screenctl] invalid opt.queueTimeoutMs: must be an integer from 1 to 2147483647, using default 60000',
        logDetail: '[w-screenctl] invalid opt.logDetail: must be a boolean, using default false',
        funLog: '[w-screenctl] invalid opt.funLog: must be a function, using default console',
    }
    const allOf = (v) => Object.fromEntries(NAMES.map((k) => [k, v]))

    it('O1 三個名額選項未給、給了而無效（零或負、小數、文字、物件、無限大、存取器拋錯）→ 取預設，照常啟動', async function() {
        this.timeout(60000)
        const bads = [
            ['未給', {}],
            ['零或負', { maxConcurrent: 0, maxQueue: -1, queueTimeoutMs: 0 }],
            ['小數', allOf(1.5)],
            ['文字', allOf('x')],
            ['物件', allOf({})],
            ['無限大', allOf(Infinity)],
            ['存取器拋錯', Object.defineProperties({}, Object.fromEntries(NAMES.map((k) => [k, {
                enumerable: true,
                configurable: true,
                get: () => {
                    throw new Error('getter')
                },
            }])))],
        ]
        for (const [label, opt] of bads) await assertDefaults(opt, label)
    })

    it('O1 數字字串照用', async () => {
        const { send, ask } = await start({ maxConcurrent: '2', maxQueue: '1', queueTimeoutMs: '40' }, PORT_OPT)
        const held = deferred()
        st.impl = () => held.promise
        const run = [await send(SHOT), await send(SHOT)]
        assert.equal(st.calls.length, 2)
        await H.captureConsole(async () => {
            const wait = await send(SHOT)
            const over = await ask(SHOT)
            assert.deepEqual([over.status, over.json], [503, BUSY])
            assert.deepEqual(await result(wait), [503, QUEUE_TIMEOUT])
        })
        held.resolve()
        for (const r of run) assert.equal((await r.done).status, 200)
        assert.equal(st.calls.length, 2)
    })

    it('O1、O2 debug:true → 無效之選項各提示一則，不含所給之值；未給 debug 者不提示', async () => {
        const bad = { maxConcurrent: 'BAD-VALUE', maxQueue: 'BAD-VALUE', queueTimeoutMs: 'BAD-VALUE', logDetail: 'BAD-VALUE', funLog: 'BAD-VALUE' }
        const hints = async (opt) => {
            getOptReader.resetWarned()
            const { r, lines } = await H.captureConsole(() => start(opt, PORT_OPT))
            await H.stop(r.server)
            assert.ok(!lines.join('\n').includes('BAD-VALUE'))
            return lines.filter((x) => x.includes('invalid opt.')).sort()
        }
        assert.deepEqual(await hints({ ...bad, debug: true }), Object.values(HINTS).sort())
        for (const debug of [undefined, 'true', 1]) assert.deepEqual(await hints({ ...bad, debug }), [])
        getOptReader.resetWarned()
    })

    it('O2 logDetail、funLog 給了而無效 → 照常啟動；失敗之紀錄寫主控台且不含原文', async () => {
        for (const opt of [{ logDetail: 'true' }, { logDetail: 1 }, { logDetail: {} }, { funLog: 'x' }, { funLog: {} }]) {
            const { server, ask } = await start(opt, PORT_OPT)
            st.impl = () => Promise.reject(new Error('SECRET-original-text'))
            const { r, out, calls } = await H.captureConsole(() => ask(CLICK))
            const label = JSON.stringify(opt)
            assert.deepEqual([r.status, r.json, calls.length], [500, UNKNOWN, 1], label)
            assert.equal(calls[0][0], '[w-screenctl] request failed', label)
            assert.ok(!out.includes('SECRET'), label)
            await H.stop(server)
        }
    })
})
