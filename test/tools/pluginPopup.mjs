// 彈出頁各狀態之截圖（帳本 PLG-11）：於完整 Chromium 開匯出後之彈出頁，以指定之狀態取代背景程式之答覆，寬 320px 各截一張
//
// 只於 Linux 容器內執行：`WSCREENCTL_E2E_PLUGIN=1 node test/tools/pluginPopup.mjs <輸出夾> [zh-TW|en] [light|dark]`
// 另把全部狀態排成一張總覽，並核對：沒有橫向捲動、沒有缺字（未翻譯）、按鈕文字不折行。不符者以離開碼 1 結束。
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import exportPlugin from '../../src/exportPlugin.mjs'
import { isE2ePlugin, startBrowser, until } from './pluginBrowser.mjs'

if (!isE2ePlugin()) {
    console.log('only runs in a Linux container with WSCREENCTL_E2E_PLUGIN=1')
    process.exit(2)
}
const [fdOut, lang = 'zh-TW', scheme = 'light'] = process.argv.slice(2)

const IDLE = { phase: 'idle', error: '', tabId: null, title: '', server: 'http://127.0.0.1:7000', hasToken: true, evaluate: false }
const ON = { ...IDLE, phase: 'on', tabId: 5, title: 'Monthly report — a page with quite a long title that does not fit on one line', evaluate: true }
const ERRORS = ['server', 'token', 'connect', 'pairing', 'peer', 'protocol', 'page', 'replaced', 'lost', 'refused', 'released', 'stopping', 'stopped', 'cancelled', 'closed', 'crashed', 'unsupported']
const STATES = {
    'first': { ...IDLE, hasToken: false },
    'idle': IDLE,
    'connecting': { ...IDLE, phase: 'connecting' },
    'on': ON,
    'on-untitled': { ...ON, title: '' },
    'lost': { ...ON, phase: 'lost' },
    'plain-http': { ...IDLE, server: 'http://192.0.2.10:7000' },
    ...Object.fromEntries(ERRORS.map((error) => [`error-${error}`, { ...IDLE, error }])),
}

const fdTmp = fs.mkdtempSync(path.join(os.tmpdir(), 'popup-'))
const { success: fdExt } = await exportPlugin(path.join(fdTmp, 'ext'), { browser: 'chrome' })
const browser = await startBrowser({ fdExt, lang })
const shots = []
let nBad = 0
const tab = await browser.openTab('about:blank')
await tab.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: scheme }] })
await tab.send('Emulation.setDeviceMetricsOverride', { width: 320, height: 200, deviceScaleFactor: 1, mobile: false })
for (const [name, view] of Object.entries(STATES)) {
    const { identifier } = await tab.send('Page.addScriptToEvaluateOnNewDocument', { source: `if (globalThis.chrome && chrome.runtime) chrome.runtime.sendMessage = async () => (${JSON.stringify({ isOk: true, value: view })})` })
    await tab.send('Page.navigate', { url: `chrome-extension://${browser.extId}/popup.html?${name}` })
    await until(() => tab.run(`location.search === '?${name}' && document.body && document.body.dataset.phase || ''`).catch(() => ''), name)
    await tab.send('Page.removeScriptToEvaluateOnNewDocument', { identifier })
    const r = await tab.run(`({
        width: document.documentElement.scrollWidth,
        height: Math.ceil(document.body.getBoundingClientRect().height),
        empty: [...document.querySelectorAll('[data-text]')].filter((e) => !e.textContent).length,
        error: document.getElementById('error').textContent,
        wrapped: [...document.querySelectorAll('button')].filter((b) => { const r = document.createRange(); r.selectNodeContents(b); return r.getClientRects().length > 1 }).length,
    })`)
    const isOk = r.width === 320 && r.empty === 0 && r.wrapped === 0 && (r.error !== '') === (view.error !== '')
    if (!isOk) nBad += 1
    console.log(`${isOk ? 'ok ' : 'BAD'} ${name}: ${JSON.stringify(r)}`)
    const png = await tab.shot({ clip: { x: 0, y: 0, width: 320, height: r.height, scale: 1 }, captureBeyondViewport: true })
    fs.writeFileSync(path.join(fdOut, `${lang}-${scheme}-${name}.png`), png)
    shots.push([name, png])
}
const sheet = `<body style="margin:0;width:2040px;display:flex;flex-wrap:wrap;gap:16px;align-items:flex-start;background:#888;font:14px sans-serif">${shots.map(([name, png]) => `<div>${name}<br><img src="data:image/png;base64,${png.toString('base64')}"></div>`).join('')}</body>`
await tab.send('Emulation.setDeviceMetricsOverride', { width: 2040, height: 800, deviceScaleFactor: 1, mobile: false })
await tab.send('Page.navigate', { url: 'about:blank' })
await until(() => tab.run('location.href === "about:blank" && document.readyState === "complete"').catch(() => false), 'sheet')
await tab.run(`document.documentElement.innerHTML = ${JSON.stringify(sheet)}; Promise.all([...document.images].map((i) => i.decode())).then(() => 1)`)
const height = await tab.run('document.documentElement.scrollHeight')
fs.writeFileSync(path.join(fdOut, `_sheet-${lang}-${scheme}.png`), await tab.shot({ clip: { x: 0, y: 0, width: 2040, height, scale: 1 }, captureBeyondViewport: true }))
await browser.stop()
fs.rmSync(fdTmp, { recursive: true, force: true })
console.log(`[popup] ${shots.length} states, ${nBad} BAD`)
process.exit(nBad === 0 ? 0 : 1)
