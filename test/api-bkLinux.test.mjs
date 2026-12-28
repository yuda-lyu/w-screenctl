// api：Linux 後端經真實 HTTP、真實 wsemi execCli 與「假冒之 xdotool 執行檔」之接縫
//
// 與 unit-bkLinux.test.mjs（execCli 替身）互補：此檔不用替身，伺服器以預設之 Linux 後端（bkLinux）直打，
// 外部程式 xdotool 由 test/tools/fakeBin.mjs 把 node 複製成 xdotool.exe 並前置於 PATH 假冒（只記錄呼叫、依設定休眠或失敗後結束），
// 不碰任何輸入裝置；每案以呼叫紀錄（calls）證明被呼叫者確為假執行檔、且打字內容確實送達它（外洩才有可能發生）。
// 規則編號對應 sgud/rule/rulebook.md（SC-D2、SC-D3 為 sc1034 之缺陷編號）。
//
// 同步方式（sgud/rule/rulebook.md〈TM-01〉）：不 sleep 取樣；逾時案以假程式永不結束、由被測物之逾時終止之；
// 慢速打字案以假程式依字數休眠（模擬 xdotool 之逐鍵延遲）。

import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import bkLinux from '../src/backend/bkLinux.mjs'
import { rawRequest } from './tools/rawHttp.mjs'
import { makeHarness } from './tools/apiHarness.mjs'
import { installFakeBin } from './tools/fakeBin.mjs'

const fdTest = path.dirname(fileURLToPath(import.meta.url))
const fdTmp = path.join(fdTest, '_tmp', 'api-bkLinux')
const fdHome = path.join(fdTmp, 'home')
const fdCase = path.join(fdTmp, 'fake')
const fdEmpty = path.join(fdTmp, 'empty-path')

const TOKEN = 'bklinux-token-0123456789abcdef'
const PORT = 8781 // 本檔使用 8781（>= 8000，固定不隨機）

const auth = () => ({ authorization: `Bearer ${TOKEN}` })

// ChromeManager 替身：本檔只測系統級端點，Chrome 不會被用到
const chromeStub = () => ({
    isOpen: () => false,
    snapshot: () => ({ state: 'closed' }),
    withPage: async () => {
        const e = new Error('chrome closed')
        e.chromeState = 'closed'
        throw e
    },
    open: async () => ({ state: 'closed' }),
    close: async () => ({ closed: false, reason: 'closed' }),
    shutdown: async () => ({ shutdown: true }),
})

const H = makeHarness({ defaults: () => ({ token: TOKEN, auditLogFile: path.join(fdTmp, 'audit.jsonl'), chromeManager: chromeStub() }) })

describe('api-bkLinux：Linux 後端經真實 execCli 與假 xdotool', function() {

    let fb = null
    let savedPath = null

    before(() => {
        fs.rmSync(fdTmp, { recursive: true, force: true })
        fs.mkdirSync(fdHome, { recursive: true })
        fs.mkdirSync(fdEmpty, { recursive: true })
        H.clearEnv()
        H.useFakeHome(fdHome)
        fb = installFakeBin(fdCase, ['xdotool'])
    })

    after(async () => {
        await H.stopAll()
        if (fb) fb.restore()
        H.restoreHome()
        H.restoreEnv()
        fs.rmSync(fdTmp, { recursive: true, force: true })
    })

    beforeEach(() => {
        fb.setCfg({})
        fs.writeFileSync(path.join(fdCase, 'calls.jsonl'), '')
    })

    afterEach(async () => {
        await H.stopAll()
        if (savedPath !== null) {
            process.env.PATH = savedPath
            savedPath = null
        }
    })

    const start = () => H.start({ port: PORT, backend: bkLinux })
    const post = (p, body) => rawRequest({ port: PORT, method: 'POST', path: p, body, headers: auth() })
    const postCaptured = (p, body) => H.captureConsole(() => post(p, body))

    it('[SC-D2] 成功路徑：/keyboard/type 經假 xdotool 送達，回 { ok: true }（回應形狀不變）', async () => {
        await start()
        const r = await post('/keyboard/type', { text: 'hello world' })
        assert.equal(r.status, 200)
        assert.deepEqual(r.json, { ok: true })
        const calls = fb.calls()
        assert.equal(calls.length, 1, '恰呼叫假 xdotool 一次（證明被呼叫者是假執行檔）')
        assert.equal(calls[0].bin, 'xdotool')
        assert.deepEqual([calls[0].sub, ...calls[0].args], ['type', '--clearmodifiers', '--', 'hello world'])
        assert.ok(typeof calls[0].display === 'string' && calls[0].display.length > 0, 'DISPLAY 有傳給子程序')
    })

    for (const [label, text] of [
        ['含 timeout 字樣之打字內容', 'my timeout note: Zq7#hunter2'],
        ['類密碼之打字內容（含非 ASCII 段）', 'Xk9$pass-W0rd!中文Tail77'],
    ]) {
        it(`[SC-D2] /keyboard/type 失敗：${label} 不得出現在 HTTP 回應與 console；失敗不被誤判為逾時`, async () => {
            await start()
            fb.setCfg({ exitCode: 1 })
            const { r, out } = await postCaptured('/keyboard/type', { text })
            const calls = fb.calls()
            assert.ok(calls.some((c) => c.args.some((a) => a.includes('timeout note') || a.includes('Xk9$pass'))), '打字內容確已送到假 xdotool（外洩才有可能發生）')
            assert.equal(r.status, 500)
            assert.equal(r.json.ok, false)
            assert.equal(r.json.error, 'xdotool failed', '固定詞彙')
            assert.equal(r.json.code, 'UNKNOWN', '一般失敗不得被打字內容中之 timeout 字樣誤判為 TIMEOUT')
            assert.equal(r.json.retry, 'never')
            for (const bad of ['timeout note', 'hunter2', 'Xk9', 'pass-W0rd', 'Tail77', '中文', 'clearmodifiers', 'Command failed', 'fake xdotool']) {
                assert.ok(!r.text.includes(bad), `HTTP 回應不得含「${bad}」：${r.text}`)
                assert.ok(!out.includes(bad), `console 不得含「${bad}」：${out}`)
            }
            assert.match(out, /^\[w-screenctl\] request failed .*kind: 'UNKNOWN'.*route: 'POST \/keyboard\/type'/, 'console 仍留下失敗之摘要（可診斷）')
        })
    }

    it('[SC-D2] 滑鼠、鍵盤 key 失敗：回應與 console 不含座標與鍵名（引數）', async () => {
        await start()
        fb.setCfg({ exitCode: 1 })
        const a = await postCaptured('/mouse/click', { x: 31337, y: 4242 })
        const b = await postCaptured('/keyboard/key', { keys: 'ctrl+Scroll_Lock' })
        for (const { r, out } of [a, b]) {
            assert.equal(r.json.error, 'xdotool failed')
            for (const bad of ['31337', '4242', 'Scroll_Lock', 'mousemove', 'Command failed']) {
                assert.ok(!r.text.includes(bad) && !out.includes(bad), `不得含「${bad}」`)
            }
        }
    })

    it('KEY-02 不認得之鍵名 → 400 VALIDATION，不起 xdotool；回應與 console 不含鍵名', async () => {
        await start()
        for (const keys of ['ctrl+SecretKeyName', 'KP_Enter', 'ctrl+minus', 'a+b']) {
            const { r, out } = await postCaptured('/keyboard/key', { keys })
            assert.deepEqual([r.status, r.json], [400, { ok: false, error: '"keys" has an unknown key name', code: 'VALIDATION', retry: 'never' }], keys)
            assert.equal(out, '')
        }
        assert.deepEqual(fb.calls(), [])
    })

    it('BKL-04 送達 xdotool 之引數：負座標、標點鍵、換行', async () => {
        await start()
        for (const [p, body] of [
            ['/mouse/click', { x: -1920, y: -5 }],
            ['/keyboard/key', { keys: 'Ctrl+-' }],
            ['/keyboard/type', { text: 'a\r\nb' }],
        ]) assert.deepEqual((await post(p, body)).json, { ok: true }, p)
        assert.deepEqual(fb.calls().map((c) => [c.sub, ...c.args]), [
            ['mousemove', '--', '-1920', '-5', 'click', '1'],
            ['key', '--', 'ctrl+U2d'],
            ['type', '--clearmodifiers', '--', 'a'],
            ['key', 'Return'],
            ['type', '--clearmodifiers', '--', 'b'],
        ])
    })

    it('[SC-D2] 真逾時（假 xdotool 永不結束）：由 execCli 之逾時結果判定 → code TIMEOUT、retry after_1s、固定訊息', async function() {
        this.timeout(60000)
        await start()
        fb.setCfg({ hang: true })
        const { r, out } = await postCaptured('/keyboard/key', { keys: 'Return' })
        assert.equal(fb.calls().length, 1, '假 xdotool 確被啟動')
        assert.equal(r.status, 504)
        assert.equal(r.json.ok, false)
        assert.equal(r.json.error, 'xdotool timeout')
        assert.equal(r.json.code, 'TIMEOUT')
        assert.equal(r.json.retry, 'after_1s')
        assert.match(out, /^\[w-screenctl\] request failed .*kind: 'TIMEOUT'.*route: 'POST \/keyboard\/key'/)
    })

    it('[SC-D2] xdotool 不存在（PATH 內找不到）→ 固定訊息 "xdotool unavailable"，不含 PATH 或原生錯誤文字', async () => {
        await start()
        savedPath = process.env.PATH
        process.env.PATH = fdEmpty
        const { r, out } = await postCaptured('/keyboard/key', { keys: 'Return' })
        assert.equal(r.json.ok, false)
        assert.equal(r.json.error, 'xdotool unavailable')
        assert.equal(r.json.code, 'UNKNOWN')
        for (const bad of ['spawn', 'ENOENT', fdEmpty]) {
            assert.ok(!r.text.includes(bad) && !out.includes(bad), `不得含「${bad}」`)
        }
    })

    it('[SC-D3] 長文字之打字耗時超過舊固定 5 秒仍成功：逾時隨字數放寬（假 xdotool 每字 12 ms，600 字約 7.2 秒）', async function() {
        this.timeout(60000)
        await start()
        fb.setCfg({ msPerChar: 12 })
        const text = Array.from({ length: 600 }, (_, i) => String.fromCharCode(97 + (i % 26))).join('')
        const t0 = Date.now()
        const r = await post('/keyboard/type', { text })
        const dt = Date.now() - t0
        assert.deepEqual(r.json, { ok: true }, `回應：${r.text}`)
        assert.ok(dt > 5000, `此案之鑑別前提：耗時須超過舊固定逾時 5000 ms（實際 ${dt} ms）；不成立即須調高每字延遲`)
        const calls = fb.calls()
        assert.equal(calls.length, 1)
        assert.equal(calls[0].args[calls[0].args.length - 1], text, '文字完整送達')
    })
})
