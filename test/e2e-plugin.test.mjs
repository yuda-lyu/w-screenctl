// e2e：以外掛操作使用者之瀏覽器——匯出外掛、開彈出頁、填位址與配對碼、按下允許、由 HTTP 下指令、頁面確有反應（規則帳本 PLG-05、PLG-07～PLG-09、PLG-12）
//
// 預設不執行：須完整 Chromium 載入外掛。只在 Linux 容器內且環境變數 WSCREENCTL_E2E_PLUGIN 恰為 '1' 時才跑，否則各案 pending 並印原因。
// 有 DISPLAY 者（如以 xvfb-run 執行）另以有頭視窗跑同一組案例。
// 外掛之彈出頁與使用者自己之操作一律以真滑鼠、真鍵盤事件進行；受控分頁只由 HTTP 指令操作。
import './tools/denyBrowser.mjs'
import './tools/noWinBackend.mjs'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import exportPlugin from '../src/exportPlugin.mjs'
import { isE2ePlugin, startBrowser, servePages, until } from './tools/pluginBrowser.mjs'

const PORT = 8844
const TOKEN = 'caller-0123456789abcdef'
const CODE = 'pairing-code-0123456789'

const PAGE = `<!doctype html><title>first</title><style>body{margin:0;height:3000px}body>*{position:absolute}</style>
<button id=b style="left:50px;top:50px;width:100px;height:40px">b</button>
<input id=i style="left:50px;top:110px;width:200px;height:24px">
<div id=g draggable=true style="left:50px;top:200px;width:60px;height:40px;background:#c00"></div>
<div id=d style="left:300px;top:200px;width:120px;height:80px;background:#0a0"></div>
<script>
log = []
for (const t of ['click', 'dblclick', 'contextmenu', 'keydown', 'wheel']) addEventListener(t, (e) => log.push([t, e.isTrusted, e.target.id || '', e.key || e.button || 0]), true)
g.addEventListener('dragstart', (e) => e.dataTransfer.setData('text/plain', 'payload'))
d.addEventListener('dragover', (e) => e.preventDefault())
d.addEventListener('drop', (e) => { e.preventDefault(); log.push(['drop', e.isTrusted, e.dataTransfer.getData('text/plain'), 0]) })
</script>`

const ask = async (method, route, body) => {
    const res = await fetch(`http://127.0.0.1:${PORT}${route}`, { method, headers: { 'authorization': `Bearer ${TOKEN}`, 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) })
    return { status: res.status, json: await res.json() }
}
const ok = async (method, route, body) => {
    const r = await ask(method, route, body)
    assert.equal(r.status, 200, `${route}: ${JSON.stringify(r.json)}`)
    return r.json
}
const evaluate = async (script) => (await ok('POST', '/chrome/evaluate', { script })).result

for (const isHeadless of [true, false]) {
    describe(`e2e-plugin：以外掛操作使用者之瀏覽器（${isHeadless ? '無頭' : '有頭'}）`, function() {
        this.timeout(60000)

        let fdTmp
        let pages
        let server
        let browser
        let tab
        let popup

        before(async function() {
            if (!isE2ePlugin() || (!isHeadless && !process.env.DISPLAY)) {
                console.log(`      略過：須於 Linux 容器內執行且 WSCREENCTL_E2E_PLUGIN 為 '1'${isHeadless ? '' : '，並有 DISPLAY'}`)
                this.skip()
            }
            const { default: WScreenctl } = await import('../src/WScreenctl.mjs')
            fdTmp = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-plugin-'))
            pages = await servePages({ '/a': PAGE, '/b': '<title>second</title>b' })
            server = await WScreenctl({ port: PORT, token: TOKEN, pluginToken: CODE, driver: 'plugin', enableEvaluate: true, auditLogFile: path.join(fdTmp, 'audit.jsonl'), backend: { getMemoryInfo: async () => null }, funLog: () => {} })
            const r = await exportPlugin(path.join(fdTmp, 'ext'), { browser: 'chrome' })
            assert.equal(r.error, undefined)
            browser = await startBrowser({ fdExt: r.success, isHeadless })
            tab = await browser.openTab(`${pages.url}/a`)
            popup = await browser.openPopup()
        })
        after(async () => {
            if (browser) await browser.stop()
            if (server) await server.stop({ timeout: 3000 })
            if (pages) await pages.close()
            if (fdTmp) fs.rmSync(fdTmp, { recursive: true, force: true })
        })

        it('PLG-05 配對碼不符 → 說明原因，不受控；改正後按下允許 → 受控，標題與網址為使用者正在看之分頁', async () => {
            assert.deepEqual((await ask('POST', '/chrome/open', {})).json.retry, 'never')
            await popup.allow({ server: `http://127.0.0.1:${PORT}`, token: 'wrong-code-0123456789' })
            const bad = await until(async () => {
                const v = await popup.view()
                return v.error !== '' && v
            }, 'the reason')
            assert.match(bad.error, /pairing code/i)
            assert.equal((await ok('GET', '/chrome')).state, 'closed')

            await popup.allow({ token: CODE, isEvaluate: true })
            const v = await popup.phase('on')
            assert.deepEqual([v.title, v.error], ['first', ''])
            const s = await ok('GET', '/chrome')
            assert.deepEqual([s.state, s.url, s.driver, s.plugin.browser, s.plugin.input, s.plugin.evaluate], ['open', `${pages.url}/a`, 'plugin', 'chromium', 'native', true])
        })

        it('PLG-07 點擊、雙擊、右鍵、拖放、滾動、打字、按鍵：頁面確有反應，且為瀏覽器自己產生之事件', async () => {
            await ok('POST', '/chrome/mouse/click', { x: 100, y: 70 })
            await ok('POST', '/chrome/mouse/click', { x: 100, y: 70, button: 3 })
            await ok('POST', '/chrome/mouse/drag', { fromX: 70, fromY: 220, toX: 350, toY: 240 })
            assert.deepEqual(await evaluate('const r = log; log = []; r'), [['click', true, 'b', 0], ['contextmenu', true, 'b', 2], ['drop', true, 'payload', 0]])
            await ok('POST', '/chrome/mouse/click', { x: 100, y: 122 })
            await ok('POST', '/chrome/keyboard/type', { text: 'aB 中😀' })
            assert.equal(await evaluate('i.value'), 'aB 中😀')
            await ok('POST', '/chrome/keyboard/key', { keys: 'Control+a' })
            await ok('POST', '/chrome/keyboard/key', { keys: 'Delete' })
            assert.equal(await evaluate('i.value'), '')
            await ok('POST', '/chrome/mouse/scroll', { x: 400, y: 400, direction: 'down', amount: 3 })
            await until(() => evaluate('scrollY').then((y) => y === 300), 'scrolled')
            await evaluate('scrollTo(0, 0)')
        })

        it('PLG-07 截圖：寬高等於頁面，內容為目前畫面', async () => {
            const { image } = await ok('POST', '/chrome/screenshot')
            const png = Buffer.from(image, 'base64')
            assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], await evaluate('[innerWidth, innerHeight]'))
            const color = await tab.run(`(async () => {
                const u8 = Uint8Array.from(atob(${JSON.stringify(image)}), (c) => c.charCodeAt(0))
                const b = await createImageBitmap(new Blob([u8]))
                const x = new OffscreenCanvas(b.width, b.height).getContext('2d')
                x.drawImage(b, 0, 0)
                return [...x.getImageData(360, 240, 1, 1).data]
            })()`)
            assert.deepEqual(color, [0, 170, 0, 255])
        })

        it('PLG-09 導頁與 replace：另開之分頁在背景，使用者正在看之分頁不變；彈出頁改示新分頁', async () => {
            const before = (await browser.targets()).filter((t) => t.type === 'page').length
            const r = await ok('POST', '/chrome/open', { url: `${pages.url}/b`, mode: 'replace' })
            assert.deepEqual([r.reused, r.gotoOk, r.url], [false, true, `${pages.url}/b`])
            assert.equal((await browser.targets()).filter((t) => t.type === 'page').length, before + 1)
            assert.equal(await tab.run('document.visibilityState'), 'visible')
            assert.equal(await evaluate('document.title'), 'second')
            await until(async () => (await popup.view()).title === 'second', 'the title of the new tab')
            const shot = Buffer.from((await ok('POST', '/chrome/screenshot')).image, 'base64')
            assert.ok(shot.length > 100, '背景分頁亦可截圖')
        })

        it('PLG-09 DELETE：結束控制，伺服器所開之分頁關閉、使用者之分頁保留；須由使用者重新允許', async () => {
            assert.equal((await ok('DELETE', '/chrome')).closed, true)
            await until(async () => !(await browser.targets()).some((t) => t.url === `${pages.url}/b`), 'the tab closed')
            assert.equal(await tab.run('document.title'), 'first')
            assert.equal((await ask('POST', '/chrome/mouse/click', { x: 1, y: 1 })).json.code, 'CHROME_NOT_OPEN')
            assert.match((await popup.phase('idle')).error, /server ended/i)
        })

        it('PLG-05 使用者按停止 → 立即結束，之後之指令不執行', async () => {
            await popup.allow()
            await popup.phase('on')
            await evaluate('log = []')
            await popup.stop()
            await popup.phase('idle')
            await until(async () => (await ok('GET', '/chrome')).state === 'closed', 'closed')
            assert.equal((await ok('GET', '/chrome')).lastError, 'control was stopped in the browser extension')
            assert.equal((await ask('POST', '/chrome/mouse/click', { x: 100, y: 70 })).status, 503)
            assert.deepEqual(await tab.run('log'), [])
        })

    })
}
