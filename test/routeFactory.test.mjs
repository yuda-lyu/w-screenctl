// unit：src/routeFactory.mjs（操作路由之包裝）
//
// spec：帳本 FAIL-01、LANE-01。失敗一律拋 gate.genFail（代碼、狀態碼、固定文字，原例外於 cause），成敗留於 request.app.opResult，不自行寫主控台。
// 名額、時限、補做放開經真 HTTP 之行為見 api-lanes；此處以替身關卡與真名額驗證包裝本身。

import assert from 'node:assert/strict'
import genRouteFactory from '../src/routeFactory.mjs'
import genLane from '../src/util/genLane.mjs'
import { consoleText } from './tools/consoleText.mjs'

// 替身之關卡：genFail 只把引數帶在錯誤上
class Fail extends Error {

    constructor(kind, status, msg, { data, cause }) {
        super(msg)
        Object.assign(this, { kind, status, data })
        this.cause = cause
    }

}
const gate = { genFail: (...a) => new Fail(...a) }

const LANE = () => genLane({ maxConcurrent: 1, maxQueue: 0, queueTimeoutMs: 1000 })
const genReq = (payload = {}) => ({ payload, app: {}, active: () => true, raw: { res: { once: () => {} } } })
const chromeStub = (open, page = {}) => ({ isOpen: () => open, withPage: async (fn) => fn({ page }) })

// 執行一次，回傳所拋之錯誤（或結果）與期間之主控台輸出
async function call(handler, request = genReq()) {
    const orig = { ...console }
    const lines = []
    for (const k of ['log', 'info', 'warn', 'error']) console[k] = (...a) => lines.push(consoleText(a))
    try {
        const out = await handler(request).then((r) => ({ r }), (err) => ({ err }))
        return { ...out, lines, opResult: request.app.opResult }
    }
    finally {
        Object.assign(console, orig)
    }
}

const rejecting = (v) => async () => {
    throw v
}

const UNKNOWN = ['UNKNOWN', 500, 'the operation failed', { retry: 'never' }]
const CLOSED = ['CHROME_NOT_OPEN', 503, 'chrome is not open', { retry: 'after_recovery' }]
const brief = (e) => [e.kind, e.status, e.message, e.data]

describe('routeFactory', () => {

    const wrappers = [
        ['genOp', (v) => genRouteFactory(gate, null).genOp('mouse/click', LANE(), rejecting(v))],
        ['genPageOp（Chrome 開啟中）', (v) => genRouteFactory(gate, chromeStub(true)).genPageOp('chrome/mouse/click', LANE(), rejecting(v))],
    ]
    for (const [name, make] of wrappers) {
        it(`${name}：任何拒絕值皆拋 genFail（固定文字、原例外於 cause），opResult 為失敗，主控台 0 則`, async () => {
            for (const v of [new Error('C:/secret/path'), 'plain boom', null, undefined, new Error(''), 404, { a: 1 }]) {
                const { err, lines, opResult } = await call(make(v))
                assert.ok(err instanceof Fail, String(v))
                assert.deepEqual(brief(err), UNKNOWN, String(v))
                assert.equal(err.cause, v)
                assert.deepEqual(opResult, { ok: false, code: 'UNKNOWN' })
                assert.deepEqual(lines, [])
            }
        })

        it(`${name}：失敗之分類依 failInfo（逾時、鍵名不認得）`, async () => {
            const tmo = (await call(make(Object.assign(new Error('x'), { code: 'TIMEOUT' })))).err
            assert.deepEqual(brief(tmo), ['TIMEOUT', 504, 'the operation timed out', { retry: 'after_1s' }])
            const key = (await call(make(new Error('keyboard.press: Unknown key: "abc"')))).err
            assert.deepEqual(brief(key), ['VALIDATION', 400, '"keys" has an unknown key name', { retry: 'never' }])
        })
    }

    it('成功：回傳函數之結果，opResult 為成功；函數收到 payload 與 step', async () => {
        const seen = []
        const { genOp, genPageOp } = genRouteFactory(gate, chromeStub(true, { id: 'page' }))
        const a = await call(genOp('mouse/click', LANE(), async (p, step) => {
            seen.push(p, typeof step.isLate, step.isLate(), typeof step.setRelease)
            return { ok: true, a: 1 }
        }), genReq({ x: 1 }))
        assert.deepEqual([a.r, a.opResult, a.lines], [{ ok: true, a: 1 }, { ok: true }, []])
        assert.deepEqual(seen, [{ x: 1 }, 'function', false, 'function'])
        const b = await call(genPageOp('chrome/mouse/click', LANE(), async (page, p, step) => [page.id, p, step.isLate()]), genReq({ x: 2 }))
        assert.deepEqual([b.r, b.opResult], [['page', { x: 2 }, false], { ok: true }])
    })

    it('沒有本體（payload 為 null）→ 函數收到空物件', async () => {
        const { genOp } = genRouteFactory(gate, null)
        assert.deepEqual((await call(genOp('chrome/delete', LANE(), async (p) => p), genReq(null))).r, {})
    })

    it('genPageOp（Chrome 已關閉）：不論拒絕值為何（Error、字串、null、函式、已帶 chromeState），皆為 CHROME_NOT_OPEN／503／after_recovery', async () => {
        const tagged = Object.assign(new Error('starting up'), { chromeState: 'starting' })
        for (const v of [new Error('page died'), 'plain boom', null, Object.assign(() => {}, { note: 'fn reject' }), tagged]) {
            const { err, opResult } = await call(genRouteFactory(gate, chromeStub(false)).genPageOp('chrome/mouse/click', LANE(), rejecting(v)))
            assert.deepEqual(brief(err), CLOSED, String(v))
            assert.deepEqual(opResult, { ok: false, code: 'CHROME_NOT_OPEN' })
        }
    })

    it('genOp 不看 Chrome 是否開啟（/chrome/open 啟動失敗時 Chrome 本就未開）', async () => {
        const { err } = await call(genRouteFactory(gate, chromeStub(false)).genOp('chrome/open', LANE(), rejecting(new Error('browser launch failed'))))
        assert.deepEqual(brief(err), ['UNKNOWN', 500, 'browser launch failed', { retry: 'never' }])
    })

    it('genPageOp isScript：腳本自己之錯誤以 data.scriptError 帶回原文，種類為 UNKNOWN／500／never；其餘失敗同一般路由', async () => {
        const run = async (v, open = true) => (await call(genRouteFactory(gate, chromeStub(open)).genPageOp('chrome/evaluate', LANE(), rejecting(v), { isScript: true }))).err
        for (const [v, scriptError] of [[new Error('ReferenceError: foo is not defined'), 'ReferenceError: foo is not defined'], ['my timeout', 'my timeout'], [null, 'unknown error']]) {
            const e = await run(v)
            assert.deepEqual(brief(e), ['UNKNOWN', 500, 'the script failed', { retry: 'never', scriptError }])
            assert.equal(e.cause, v)
        }
        assert.deepEqual(brief(await run(Object.assign(new Error('evaluate timeout[5000ms]'), { code: 'TIMEOUT' }))), ['TIMEOUT', 504, 'evaluate timeout[5000ms]', { retry: 'after_1s' }])
        assert.deepEqual(brief(await run(new Error('x'), false)), CLOSED)
    })

    it('沒有輪到執行者：函數不執行，opResult 為名額之失敗', async () => {
        const lane = LANE()
        lane.stop()
        let n = 0
        const { err, opResult } = await call(genRouteFactory(gate, null).genOp('mouse/click', lane, async () => {
            n += 1
        }))
        assert.deepEqual(brief(err), ['STOPPING', 503, 'the server is stopping', { retry: 'after_1s' }])
        assert.deepEqual([opResult, n], [{ ok: false, code: 'STOPPING' }, 0])
    })

})
