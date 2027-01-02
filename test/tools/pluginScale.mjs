// 截圖與座標：螢幕縮放 1、1.25、1.5、2 × 頁面縮放 50%、110%、150% 共 12 種，各斷言圖之寬高等於頁面，
// 且由圖上找到之四角與中央色塊之位置，點擊後皆命中該色塊（帳本 PLG-07）
//
// 只於 Linux 容器內執行，須有 DISPLAY：`WSCREENCTL_E2E_PLUGIN=1 xvfb-run -a -s '-screen 0 2400x1800x24' node test/tools/pluginScale.mjs`
// 任一種不符者以離開碼 1 結束。
import './noWinBackend.mjs'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import exportPlugin from '../../src/exportPlugin.mjs'
import { isE2ePlugin, startBrowser, servePages, sleep, until } from './pluginBrowser.mjs'

if (!isE2ePlugin() || !process.env.DISPLAY) {
    console.log('only runs in a Linux container with WSCREENCTL_E2E_PLUGIN=1 and DISPLAY')
    process.exit(2)
}
const { default: WScreenctl } = await import('../../src/WScreenctl.mjs')

const PORT = 8845
const TOKEN = 'caller-0123456789abcdef'
const CODE = 'pairing-code-0123456789'
const COLORS = { tl: [255, 0, 0], tr: [0, 255, 0], bl: [0, 0, 255], br: [255, 255, 0], c: [255, 0, 255] }
const PAGE = `<!doctype html><title>scale</title><style>body{margin:0;height:4000px;background:#fff}div{position:fixed;width:16px;height:16px}</style>
<div id=tl style="left:0;top:0;background:#f00"></div><div id=tr style="right:0;top:0;background:#0f0"></div>
<div id=bl style="left:0;bottom:0;background:#00f"></div><div id=br style="right:0;bottom:0;background:#ff0"></div>
<div id=c style="left:calc(50% - 8px);top:calc(50% - 8px);background:#f0f"></div>
<script>hits = []; addEventListener('click', (e) => hits.push([e.target.id, e.clientX, e.clientY]), true)</script>`

const ask = async (method, route, body) => {
    const res = await fetch(`http://127.0.0.1:${PORT}${route}`, { method, headers: { 'authorization': `Bearer ${TOKEN}`, 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) })
    const json = await res.json()
    if (res.status !== 200) throw new Error(`${route}: ${JSON.stringify(json)}`)
    return json
}
const evaluate = async (script) => (await ask('POST', '/chrome/evaluate', { script })).result

const fdTmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scale-'))
const pages = await servePages({ '/': PAGE })
const server = await WScreenctl({ port: PORT, token: TOKEN, pluginToken: CODE, driver: 'plugin', enableEvaluate: true, auditLog: false, funLog: () => {}, backend: { getMemoryInfo: async () => null } })
const { success: fdExt } = await exportPlugin(path.join(fdTmp, 'ext'), { browser: 'chrome', server: `http://127.0.0.1:${PORT}`, token: CODE })

let nBad = 0
for (const scale of [1, 1.25, 1.5, 2]) {
    const browser = await startBrowser({ fdExt, isHeadless: false, scale })
    await browser.openTab(`${pages.url}/`)
    const popup = await browser.openPopup()
    await popup.allow({ isEvaluate: true })
    await popup.phase('on')
    const tabId = await popup.run('chrome.runtime.sendMessage({ type: "view" }).then((r) => r.value.tabId)')
    for (const zoom of [0.5, 1.1, 1.5]) {
        await popup.run(`chrome.tabs.setZoom(${tabId}, ${zoom})`)
        // 螢幕之實際像素與頁面座標之比；等版面改完
        await until(() => evaluate('devicePixelRatio').then((r) => Math.abs(r - scale * zoom) < 0.02), `zoom ${zoom}`)
        await sleep(300)
        const page = await evaluate('hits = []; [innerWidth, innerHeight, document.documentElement.clientWidth]')
        const t = Date.now()
        const { image } = await ask('POST', '/chrome/screenshot')
        const ms = Date.now() - t
        const png = Buffer.from(image, 'base64')
        const size = [png.readUInt32BE(16), png.readUInt32BE(20)]
        // 於另一分頁解碼，取各色塊像素之重心
        const at = await popup.run(`(async () => {
            const u8 = Uint8Array.from(atob(${JSON.stringify(image)}), (c) => c.charCodeAt(0))
            const b = await createImageBitmap(new Blob([u8]))
            const x = new OffscreenCanvas(b.width, b.height).getContext('2d')
            x.drawImage(b, 0, 0)
            const d = x.getImageData(0, 0, b.width, b.height).data
            const r = {}
            for (const [id, want] of Object.entries(${JSON.stringify(COLORS)})) {
                let [n, sx, sy] = [0, 0, 0]
                for (let i = 0; i < d.length; i += 4) {
                    if (want.every((v, k) => Math.abs(v - d[i + k]) < 40)) { n += 1; sx += (i / 4) % b.width; sy += Math.floor(i / 4 / b.width) }
                }
                r[id] = n ? [Math.round(sx / n), Math.round(sy / n)] : null
            }
            return r
        })()`)
        for (const p of Object.values(at)) if (p) await ask('POST', '/chrome/mouse/click', { x: p[0], y: p[1] })
        const hits = await evaluate('hits')
        const isSize = Math.abs(size[0] - page[0]) <= 1 && Math.abs(size[1] - page[1]) <= 1
        const isHit = hits.map((h) => h[0]).join() === 'tl,tr,bl,br,c'
        if (!isSize || !isHit) nBad += 1
        console.log(`scale ${scale} zoom ${zoom}: page ${page.slice(0, 2).join('x')} (content ${page[2]}) image ${size.join('x')} ${ms} ms, hits ${hits.map((h) => `${h[0]}@${h[1]},${h[2]}`).join(' ')} ${isSize && isHit ? 'ok' : 'BAD'}`)
    }
    await browser.stop()
}
await server.stop({ timeout: 3000 })
await pages.close()
fs.rmSync(fdTmp, { recursive: true, force: true })
console.log(nBad === 0 ? 'all 12 ok' : `${nBad} of 12 BAD`)
process.exit(nBad === 0 ? 0 : 1)
