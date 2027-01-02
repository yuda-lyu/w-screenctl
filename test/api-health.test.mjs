// api：GET /health 之記憶體資訊快取（30 秒）
//
// 直打真實 Hapi server（真 port、真 HTTP）；系統級後端以替身注入（opt.backend），getMemoryInfo 由測試以閘門控制何時完成，
// 因此能以「事件」（請求已到達處理器、後端被呼叫幾次）而非延時判定「並行之請求是否共用同一次查詢」。
// 規則編號：SC-D6（sgud/rule/rulebook.md〈HLT-01〉）。修前為手寫快取：快取過期後並行之 N 個請求各自查詢後端（查詢尚未完成時快取仍是舊值或空）。
//
// 同步方式（sgud/rule/rulebook.md〈TM-01〉）：不 sleep；到達與完成皆以 Promise／事件閘門同步；
// 快取過期以 node:test 之假時鐘（只假 Date）推進，不等真實 30 秒。

import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { mock } from 'node:test'
import { fileURLToPath } from 'node:url'
import { rawRequest } from './tools/rawHttp.mjs'
import { makeHarness } from './tools/apiHarness.mjs'
import { deferred, guard } from './tools/respTap.mjs'

const fdTest = path.dirname(fileURLToPath(import.meta.url))
const fdTmp = path.join(fdTest, '_tmp', 'api-health')
const fdHome = path.join(fdTmp, 'home')

const TOKEN = 'health-token-0123456789abcdef'
const P1 = 8782
const P2 = 8783 // 本檔使用 8782、8783（>= 8000，固定不隨機）

const GB = 1073741824
const MEM = { total: 16 * GB, used: 8 * GB, available: 8 * GB, chromeRSS: 512 * 1048576 }
const MEM_TEXT = { total: '16.0GB', used: '8.0GB', available: '8.0GB', chromeRSS: '512MB' }

const chromeStub = () => ({
    isOpen: () => false,
    snapshot: () => ({ state: 'closed' }),
    withPage: async () => {
        throw new Error('not used')
    },
    open: async () => ({ state: 'closed' }),
    close: async () => ({ closed: false, reason: 'closed' }),
    shutdown: async () => ({ shutdown: true }),
})

// 後端替身：getMemoryInfo 計次、可由測試以閘門暫停；mode 決定回傳（value）、null、或拋錯
function makeBackend(st) {
    const noop = async () => {}
    return {
        screenshot: async () => 'QUFB',
        mouseClick: noop,
        mouseDblClick: noop,
        mouseDrag: noop,
        mouseScroll: noop,
        keyboardKey: noop,
        keyboardType: noop,
        getMemoryInfo: async () => {
            st.calls++
            if (st.entered) st.entered.resolve()
            if (st.gate) await st.gate.promise
            if (st.mode === 'throw') throw new Error('memory boom')
            if (st.mode === 'null') return null
            return st.value
        },
    }
}

const H = makeHarness({ defaults: () => ({ token: TOKEN, auditLog: false, chromeManager: chromeStub() }) })
const health = (port) => rawRequest({ port, path: '/health' })

describe('api-health：GET /health 記憶體快取', function() {

    before(() => {
        fs.rmSync(fdTmp, { recursive: true, force: true })
        fs.mkdirSync(fdHome, { recursive: true })
        H.clearEnv()
        H.useFakeHome(fdHome)
    })

    after(async () => {
        await H.stopAll()
        H.restoreHome()
        H.restoreEnv()
        fs.rmSync(fdTmp, { recursive: true, force: true })
    })

    afterEach(async () => {
        mock.restoreAll()
        mock.timers.reset()
        await H.stopAll()
    })

    // 啟動伺服器並掛「請求已到達處理器」之計數（onPreHandler 之後即進處理器）：回傳 { srv, arrived(n) }——到達第 n 個請求時 resolve
    async function startWith(port, st) {
        const srv = await H.start({ port, backend: makeBackend(st) })
        let n = 0
        const waiters = []
        srv.ext('onPreHandler', (request, h) => {
            n++
            for (const w of waiters) if (n >= w.n) w.d.resolve()
            return h.continue
        })
        const arrived = (k) => {
            const d = deferred()
            if (n >= k) d.resolve()
            else waiters.push({ n: k, d })
            return d.promise
        }
        return { srv, arrived }
    }

    // 讓出事件迴圈數輪（非時間等待）：已到達處理器之請求先把同步與微任務部分跑完，才判斷「後端被呼叫幾次」
    const drain = async () => {
        for (let i = 0; i < 5; i++) await new Promise((resolve) => setImmediate(resolve))
    }

    it('[SC-D6] 回應形狀不變：status／platform／chrome／uptime／memory（格式化字串）', async () => {
        const st = { calls: 0, value: MEM, mode: 'value' }
        await startWith(P1, st)
        const r = await health(P1)
        assert.equal(r.status, 200)
        assert.deepEqual(Object.keys(r.json).sort(), ['chrome', 'memory', 'platform', 'status', 'uptime'])
        assert.equal(r.json.status, 'ok')
        assert.equal(r.json.chrome, 'closed')
        assert.deepEqual(r.json.memory, MEM_TEXT)
    })

    it('[SC-D6] 並行之 6 個請求共用同一次後端查詢（後端被呼叫 1 次），皆得到同一份記憶體資訊', async () => {
        const st = { calls: 0, value: MEM, mode: 'value', gate: deferred(), entered: deferred() }
        const { arrived } = await startWith(P1, st)
        const reqs = Array.from({ length: 6 }, () => health(P1))
        await guard(st.entered.promise, '後端 getMemoryInfo 未被呼叫', 15000)
        await guard(arrived(6), '6 個請求未全部到達處理器', 15000)
        await drain()
        assert.equal(st.calls, 1, '查詢尚未完成時，其餘並行請求須共用執行中之查詢，不各自呼叫後端（修前為 6 次）')
        st.gate.resolve()
        const rs = await Promise.all(reqs)
        for (const r of rs) {
            assert.equal(r.status, 200)
            assert.deepEqual(r.json.memory, MEM_TEXT)
        }
        assert.equal(st.calls, 1)
    })

    it('[SC-D6] 30 秒內再請求命中快取（不再查後端）；超過 30 秒才重新查詢', async () => {
        const st = { calls: 0, value: MEM, mode: 'value' }
        await startWith(P1, st)
        mock.timers.enable({ apis: ['Date'], now: Date.now() })
        const d0 = Date.now()
        const p0 = performance.now()
        mock.method(performance, 'now', () => p0 + Date.now() - d0) // 快取以單調時鐘計時者（wsemi 晚於 1.9.136），兩個時鐘同步前進
        assert.deepEqual((await health(P1)).json.memory, MEM_TEXT)
        assert.equal(st.calls, 1)
        mock.timers.tick(29000)
        assert.deepEqual((await health(P1)).json.memory, MEM_TEXT)
        assert.equal(st.calls, 1, '29 秒時仍為快取')
        mock.timers.tick(2000) // 距首次查詢共 31 秒
        st.value = { ...MEM, used: 9 * GB }
        const r = await health(P1)
        assert.equal(st.calls, 2, '超過 30 秒須重新查詢')
        assert.equal(r.json.memory.used, '9.0GB', '回應為新查得之值')
    })

    it('[SC-D6] 後端回 null（取不到）：不快取，下一次請求重新查詢；回應 memory 為 null、狀態仍 200', async () => {
        const st = { calls: 0, mode: 'null' }
        await startWith(P1, st)
        const a = await health(P1)
        const b = await health(P1)
        assert.equal(a.status, 200)
        assert.equal(a.json.memory, null)
        assert.equal(b.json.memory, null)
        assert.equal(st.calls, 2, 'null 不得被快取（修前即如此）')
        st.mode = 'value'
        st.value = MEM
        assert.deepEqual((await health(P1)).json.memory, MEM_TEXT, '後端恢復後立即取得，不被先前之 null 擋住')
        assert.equal(st.calls, 3)
    })

    it('[SC-D6] 後端拋錯：memory 為 null、狀態 200；失敗不快取，下一次重新查詢', async () => {
        const st = { calls: 0, mode: 'throw' }
        await startWith(P1, st)
        const a = await health(P1)
        assert.equal(a.status, 200)
        assert.equal(a.json.memory, null)
        const b = await health(P1)
        assert.equal(b.json.memory, null)
        assert.equal(st.calls, 2)
    })

    it('[SC-D6] 並行請求遇後端失敗：共用同一次失敗之查詢（呼叫 1 次），全部得到 memory null，之後可重新查詢', async () => {
        const st = { calls: 0, mode: 'throw', gate: deferred(), entered: deferred() }
        const { arrived } = await startWith(P1, st)
        const reqs = Array.from({ length: 4 }, () => health(P1))
        await guard(st.entered.promise, '後端 getMemoryInfo 未被呼叫', 15000)
        await guard(arrived(4), '4 個請求未全部到達處理器', 15000)
        await drain()
        assert.equal(st.calls, 1)
        st.gate.resolve()
        for (const r of await Promise.all(reqs)) {
            assert.equal(r.status, 200)
            assert.equal(r.json.memory, null)
        }
        st.mode = 'value'
        st.value = MEM
        st.gate = null
        assert.deepEqual((await health(P1)).json.memory, MEM_TEXT)
        assert.equal(st.calls, 2)
    })

    it('[SC-D6] 快取屬於各伺服器實例（兩個實例各查各自之後端，不互相污染）', async () => {
        const st1 = { calls: 0, value: MEM, mode: 'value' }
        const st2 = { calls: 0, value: { ...MEM, total: 32 * GB }, mode: 'value' }
        await startWith(P1, st1)
        await startWith(P2, st2)
        assert.equal((await health(P1)).json.memory.total, '16.0GB')
        assert.equal((await health(P2)).json.memory.total, '32.0GB')
        assert.equal((await health(P1)).json.memory.total, '16.0GB')
        assert.deepEqual([st1.calls, st2.calls], [1, 1])
    })
})
