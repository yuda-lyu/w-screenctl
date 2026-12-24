// api：POST /chrome/evaluate 之 5 秒逾時（SC9；sgud/rule/rulebook.md〈TM-07〉）
//
// 直打真實 Hapi server（真 port、真 HTTP）；Chrome 管理器以替身注入（opt.chromeManager），page.evaluate 由測試控制（永不完成／立即完成／拋錯）。
// 修前：逾時之 error 為 `evaluate timeout 5s`（手寫 Promise.race＋setTimeout），修後為 wsemi pmTimeout 之固定格式 `evaluate timeout[5000ms]`
// （code TIMEOUT、retry after_1s 之分類不變）。
//
// 同步方式：逾時為被測物之規格（5 秒），以真實 5 秒觀察，不以假時鐘（假時鐘會連 Hapi／socket 之計時器一併推進）。
// 防懸置：rawRequest 本身有 10 秒上限。埠：8795（>= 8000，固定不隨機）。

import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { rawRequest } from './tools/rawHttp.mjs'
import { makeHarness } from './tools/apiHarness.mjs'

const fdTest = path.dirname(fileURLToPath(import.meta.url))
const fdTmp = path.join(fdTest, '_tmp', 'api-evaluate')
const fdHome = path.join(fdTmp, 'home')

const TOKEN = 'evaluate-token-0123456789abcdef'
const PORT = 8795

// page.evaluate 之行為由 st.evaluate 決定
function makeChrome(st) {
    return {
        isOpen: () => true,
        snapshot: () => ({ state: 'open' }),
        withPage: async (fn) => fn({ page: { evaluate: (script) => st.evaluate(script) } }),
        open: async () => ({ state: 'open' }),
        close: async () => ({ closed: true, reason: 'closed' }),
        shutdown: async () => ({ shutdown: true }),
    }
}

const H = makeHarness({ defaults: () => ({ token: TOKEN, auditLog: false, enableEvaluate: true }) })
const post = (script) => rawRequest({ port: PORT, method: 'POST', path: '/chrome/evaluate', body: { script }, headers: { authorization: `Bearer ${TOKEN}` } })

describe('api-evaluate：POST /chrome/evaluate', function() {

    const st = { evaluate: async () => null }

    before(async () => {
        fs.rmSync(fdTmp, { recursive: true, force: true })
        fs.mkdirSync(fdHome, { recursive: true })
        H.clearEnv()
        H.useFakeHome(fdHome)
        await H.start({ port: PORT, chromeManager: makeChrome(st) })
    })

    after(async () => {
        await H.stopAll()
        H.restoreHome()
        H.restoreEnv()
        fs.rmSync(fdTmp, { recursive: true, force: true })
    })

    it('成功：回 { ok: true, result }（回歸，回應形狀不變）', async function() {
        let seen = null
        st.evaluate = async (script) => {
            seen = script
            return { answer: 42 }
        }
        const r = await post('1+1')
        assert.equal(r.status, 200)
        assert.deepEqual(r.json, { ok: true, result: { answer: 42 } })
        assert.equal(seen, '1+1')
    })

    it('頁內腳本拋錯：訊息原樣回傳，不是逾時（回歸）', async function() {
        st.evaluate = async () => {
            throw new Error('ReferenceError: foo is not defined')
        }
        const r = await post('foo')
        assert.equal(r.status, 500)
        assert.deepEqual(r.json, { ok: false, error: 'ReferenceError: foo is not defined', code: 'UNKNOWN', retry: 'never' })
    })

    it('逾時（page.evaluate 永不完成）：5 秒後回 TIMEOUT / after_1s，訊息為固定格式 evaluate timeout[5000ms]', async function() {
        this.timeout(20000)
        st.evaluate = () => new Promise(() => {}) // 永不完成
        const t0 = Date.now()
        const r = await post('while(true){}')
        const dt = Date.now() - t0
        assert.equal(r.status, 504)
        assert.equal(r.json.ok, false)
        // spec（SC9）：改用 pmTimeout 後之固定訊息格式 `<label> timeout[<N>ms]`
        assert.equal(r.json.error, 'evaluate timeout[5000ms]')
        // 分類不變：逾時 → code TIMEOUT、retry after_1s
        assert.equal(r.json.code, 'TIMEOUT')
        assert.equal(r.json.retry, 'after_1s')
        // 確為 5 秒逾時（不是立即失敗，也不是拖到 rawRequest 之 10 秒上限）
        assert.ok(dt >= 4500 && dt < 9500, `耗時應約 5 秒（實際 ${dt}ms）`)
    })

    it('逾時後之下一個請求不受影響（計時器不殘留、路由仍可用）', async function() {
        st.evaluate = async () => 'again'
        const r = await post('1')
        assert.deepEqual(r.json, { ok: true, result: 'again' })
    })
})
