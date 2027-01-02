// 兩種驅動之對拍：同一份操作腳本於 playwright 與 plugin 各跑一次，逐項比對回覆、頁面事件序列與欄位結果（帳本 PLG-07、PLG-08、PLG-12）
//
// 只於 Linux 容器內執行（須完整 Chromium）：`WSCREENCTL_E2E_PLUGIN=1 node test/tools/pluginParity.mjs [輸出之 JSON 檔]`
// 差異不在下方 KNOWN 者以離開碼 1 結束。
import './noWinBackend.mjs'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import exportPlugin from '../../src/exportPlugin.mjs'
import { LAYOUT_KEYS } from '../../src/util/keyLayout.mjs'
import { isE2ePlugin, startBrowser, servePages, sleep, until } from './pluginBrowser.mjs'

if (!isE2ePlugin()) {
    console.log('only runs in a Linux container with WSCREENCTL_E2E_PLUGIN=1')
    process.exit(2)
}
const { default: WScreenctl } = await import('../../src/WScreenctl.mjs')

const TOKEN = 'caller-0123456789abcdef'
const CODE = 'pairing-code-0123456789'

const PAGE = `<!doctype html><title>parity</title><style>::-webkit-scrollbar{display:none}body{margin:0;height:3000px;width:3000px}body>*{position:absolute;margin:0}</style>
<button id=b style="left:50px;top:50px;width:100px;height:40px">b</button>
<input id=i style="left:50px;top:110px;width:200px;height:24px">
<textarea id=a style="left:300px;top:110px;width:200px;height:60px"></textarea>
<p id=p style="left:50px;top:200px;font:20px monospace">select this text by dragging</p>
<div id=g draggable=true style="left:50px;top:260px;width:60px;height:40px;background:#c00">drag</div>
<div id=d style="left:300px;top:260px;width:120px;height:80px;background:#0a0">drop</div>
<button id=q style="left:50px;top:360px;width:100px;height:40px" onclick="log.push(['answer', alert('x'), confirm('y'), prompt('z', 'dflt')])">ask</button>
<script>
log = []
const num = (v) => Math.round(v * 100) / 100
const KINDS = {
    key: (e) => [e.key, e.code, e.keyCode, e.which, e.location, [e.ctrlKey, e.shiftKey, e.altKey, e.metaKey].map(Number).join(''), e.repeat],
    mouse: (e) => [e.button, e.buttons, e.detail, num(e.clientX), num(e.clientY), [e.ctrlKey, e.shiftKey, e.altKey, e.metaKey].map(Number).join('')],
    wheel: (e) => [num(e.deltaX), num(e.deltaY), e.deltaMode, num(e.clientX), num(e.clientY)],
    input: (e) => [e.inputType, e.data],
    focus: () => [],
}
const TYPES = { key: 'keydown keypress keyup', mouse: 'mousedown mouseup click dblclick contextmenu auxclick dragstart dragenter dragover dragleave drop dragend', wheel: 'wheel', input: 'beforeinput input', focus: 'focusin focusout copy paste cut' }
for (const [kind, types] of Object.entries(TYPES)) {
    for (const t of types.split(' ')) addEventListener(t, (e) => {
        const row = [t, e.isTrusted, (e.target && e.target.id) || '', ...KINDS[kind](e)]
        if (t === 'dragover' && log.length && log.at(-1)[0] === 'dragover') return
        log.push(row)
    }, true)
}
g.addEventListener('dragstart', (e) => e.dataTransfer.setData('text/plain', 'payload'))
d.addEventListener('dragover', (e) => e.preventDefault())
d.addEventListener('drop', (e) => { e.preventDefault(); log.push(['dropped', e.dataTransfer.getData('text/plain')]) })
take = () => { const r = { log, i: i.value, a: a.value, sel: [i.selectionStart, i.selectionEnd], text: String(getSelection()), at: document.activeElement.id, x: scrollX, y: scrollY }; log = []; return r }
still = async () => { // 平滑捲動停下：連續 6 格位置不變
    let n = 0
    for (let at = ''; n < 6;) {
        await new Promise(requestAnimationFrame)
        const now = scrollX + ',' + scrollY
        n = now === at ? n + 1 : 0
        at = now
    }
    return 1
}
reset = () => { i.value = 'abc def'; a.value = ''; i.focus(); i.setSelectionRange(3, 3); scrollTo(0, 0); log = []; return 1 }
</script>`
const CSP = `<!doctype html><title>csp</title><p id=t>t</p>`
const HOLD = `<!doctype html><title>hold</title><button id=b style="position:absolute;left:50px;top:50px;width:100px;height:40px" onclick="this.textContent='touched'">b</button><script>addEventListener('beforeunload', (e) => { e.preventDefault(); e.returnValue = 'x' })</script>`

const SCRIPTS = {
    'undefined': 'undefined',
    'null': 'null',
    'true': 'true',
    'text': '"文字😀"',
    'int': '42',
    'NaN': 'NaN',
    'Infinity': 'Infinity',
    '-Infinity': '-Infinity',
    '-0': 'Object.is(-0, -0) ? -0 : 1',
    'BigInt': '({ n: typeof 12345678901234567890n, v: 1n.toString() })',
    'BigInt 值': '1n',
    'Date': 'new Date(0)',
    '無效之 Date': 'new Date(NaN)',
    'Map': 'new Map([[1, 2]])',
    'Set': 'new Set([1])',
    'URL': 'new URL("http://a.example/b")',
    'RegExp': '/a+/gi',
    'Error': 'Object.assign(new TypeError("m"), { stack: "s" })',
    '循環參照': 'const o = { a: 1 }; o.self = o; o',
    '共用參照': 'const c = { z: 1 }; [c, c]',
    '節點': 'document.body',
    '視窗': 'window',
    '文件': 'document',
    '函數': '() => 5',
    '函數宣告': 'function f() { return 5 }',
    '非同步函數': 'async function f() { return 5 }',
    'Promise': 'Promise.resolve({ a: [1, 2] })',
    'thenable': '({ then(f) { f(7) } })',
    '拒絕': 'Promise.reject(new Error("no"))',
    '拒絕非 Error': 'Promise.reject("no")',
    '陣列有空位': '[1, , 3]',
    '巢狀': '({ a: { b: [{ c: undefined, d: null }] } })',
    'Symbol': 'Symbol("x")',
    '型別陣列': 'new Uint8Array([1, 2, 3])',
    'ArrayBuffer': 'new ArrayBuffer(3)',
    'toJSON': '({ toJSON() { return 9 } })',
    '讀取即拋錯': '({ get x() { throw 1 }, y: 2 })',
    'DOMRect': 'new DOMRect(1, 2, 3, 4)',
    '類別實例': 'new (class A { constructor() { this.q = 1 } })()',
    '空字串結果': '""',
    '全域宣告': 'var w1 = 5; w1',
    '讀回全域': 'w1',
    '多句': 'let u = 1; u + 1',
    '拋 Error': 'throw new Error("boom")',
    '拋數字': 'throw 5',
    '拋物件': 'throw { a: 1 }',
    '拋 undefined': 'throw undefined',
    '拋 null': 'throw null',
    '拋字串': 'throw "s"',
    '拋 DOMException': 'document.querySelector("!")',
    '語法錯誤': 'a b',
    '未定義': 'nope.x',
    '名為 TimeoutError': 'const e = new Error("t"); e.name = "TimeoutError"; throw e',
    '假冒關閉': 'throw new Error("Target page, context or browser has been closed")',
    '深層': 'let o = {}; const r = o; for (let i = 0; i < 60; i += 1) o = o.a = {}; r',
    '大字串': '"x".repeat(3000000).length',
    '事件': 'new Event("x")',
    '__proto__': 'JSON.parse(\'{"__proto__":1,"a":2}\')',
    '等待': 'new Promise((r) => setTimeout(() => r("late"), 100))',
    '視窗寬高': 'typeof innerWidth',
}

const KEYS_MORE = ['Control+a', 'Control+c', 'Control+v', 'Control+x', 'Control+z', 'Shift+ArrowLeft', 'Shift+Home', 'Control+Shift+ArrowLeft', 'Control+ArrowRight', 'Alt+x', 'ControlOrMeta+a', 'Shift+a', 'Shift+A', 'Shift+1', 'Shift+Digit1', 'Shift+KeyA', 'a+b', 'Control++', '+', 'Shift+Tab', 'Shift+Numpad1', 'Control+Shift+Alt+Meta+a', 'Shift+Shift', 'Control+Control+a']
const RE_SCROLL = /Arrow|Page|Home|End|Space|Numpad|^ $/ // 會捲動頁面之鍵：等捲動停下才取結果
const KEYS_BAD = ['Nope', 'Control+Nope', 'a+', '', 'ctrl+a', '中', 'control+A']

// 一個驅動跑完全部步驟；rec(名稱, 結果)
async function runAll({ ask, url, rec, closePage }) {
    const take = async () => (await ask('POST', '/chrome/evaluate', { script: 'typeof take === "function" ? take() : "no page script"' })).json.result
    const reset = async () => {
        const r = await ask('POST', '/chrome/evaluate', { script: 'typeof reset === "function" ? reset() : 0' })
        if (r.json.result !== 1) {
            await ask('POST', '/chrome/navigate', { url: `${url}/t` })
            await until(async () => (await ask('POST', '/chrome/evaluate', { script: 'typeof reset === "function" ? reset() : 0' })).json.result === 1, 'the page')
        }
    }
    const step = async (name, method, route, body, { isPage = true, settle = false } = {}) => {
        if (isPage) await reset()
        const r = await ask(method, route, body)
        if (settle) await ask('POST', '/chrome/evaluate', { script: 'still()' })
        rec(name, isPage ? { ...r, page: await take() } : r)
    }
    const post = (name, route, body, o) => step(name, 'POST', route, body, o)
    const bare = { isPage: false }

    await step('查詢', 'GET', '/chrome', undefined, bare)
    await post('開啟：同一網址', '/chrome/open', { url: `${url}/t` }, bare)
    await post('開啟：不給網址', '/chrome/open', {}, bare)

    // 每次導頁後稍等：playwright 端於導頁失敗後，錯誤頁較晚才換上，緊接之下一次導頁會被它打斷，之後逐次錯開一格
    for (const [name, to] of Object.entries({
        '一般': `${url}/t`,
        '同頁錨點': `${url}/t#here`,
        '轉址': `${url}/go`,
        'HTTP 404': `${url}/none`,
        'about:blank': 'about:blank',
        '連不上': 'http://127.0.0.1:9/',
        '禁用之埠': 'http://127.0.0.1:1/',
        '無此主機': 'http://nohost.example/',
        'HTTP 204': `${url}/204`,
        'file': 'file:///etc/hostname',
        'file 不存在': 'file:///nope',
        'about:version': 'about:version',
        '資料網址': 'data:text/html,x',
        'javascript': 'javascript:1',
        '不是網址': 'x',
    })) {
        await post(`導頁前 ${name}`, '/chrome/navigate', { url: `${url}/p2` }, bare)
        await post(`導頁 ${name}`, '/chrome/navigate', { url: to }, bare)
        await sleep(200)
        await step(`導頁後查詢 ${name}`, 'GET', '/chrome', undefined, bare)
    }

    await post('CSP：導頁', '/chrome/navigate', { url: `${url}/csp` }, bare)
    await post('CSP：運算式', '/chrome/evaluate', { script: 'document.title' }, bare)
    await post('CSP：頁內 eval', '/chrome/evaluate', { script: 'eval("1+1")' }, bare)
    await post('CSP：new Function', '/chrome/evaluate', { script: 'new Function("return 3")()' }, bare)
    await post('CSP：之後由計時器 eval', '/chrome/evaluate', { script: 'new Promise((r) => setTimeout(() => { try { r(eval("4")) } catch (e) { r(e.name) } }, 10))' }, bare)
    await post('CSP：點擊', '/chrome/mouse/click', { x: 10, y: 10 }, bare)

    await post('回到測試頁', '/chrome/navigate', { url: `${url}/t` }, bare)

    for (const [name, button] of [['左', 1], ['中', 2], ['右', 3]]) await post(`點擊 ${name}`, '/chrome/mouse/click', { x: 100, y: 70, button })
    await post('點擊 輸入框', '/chrome/mouse/click', { x: 240, y: 122 })
    await post('點擊 小數座標', '/chrome/mouse/click', { x: 100.5, y: 70.25 })
    await post('點擊 視窗外', '/chrome/mouse/click', { x: 49000, y: 49000 })
    await post('點擊 負座標', '/chrome/mouse/click', { x: -5, y: -5 })
    await post('雙擊 按鈕', '/chrome/mouse/dblclick', { x: 100, y: 70 })
    await post('雙擊 選字', '/chrome/mouse/dblclick', { x: 65, y: 212 })
    await post('拖曳 選字', '/chrome/mouse/drag', { fromX: 52, fromY: 212, toX: 140, toY: 212 })
    await post('拖曳 右鍵', '/chrome/mouse/drag', { fromX: 52, fromY: 212, toX: 140, toY: 212, button: 3 })
    await post('拖曳 draggable', '/chrome/mouse/drag', { fromX: 70, fromY: 275, toX: 340, toY: 300 })
    await post('拖曳 draggable 到無處', '/chrome/mouse/drag', { fromX: 70, fromY: 275, toX: 200, toY: 20 })
    await post('拖曳後點擊', '/chrome/mouse/click', { x: 100, y: 70 })
    for (const direction of ['down', 'right', 'up', 'left']) await post(`滾動 ${direction}`, '/chrome/mouse/scroll', { x: 400, y: 400, direction, amount: 2 }, { settle: true })
    await post('對話框自動取消', '/chrome/mouse/click', { x: 100, y: 380 }, { settle: true })

    for (const k of [...LAYOUT_KEYS, ...KEYS_MORE]) await post(`按鍵 ${JSON.stringify(k)}`, '/chrome/keyboard/key', { keys: k }, { settle: RE_SCROLL.test(k) })
    for (const k of KEYS_BAD) await post(`按鍵（無效） ${JSON.stringify(k)}`, '/chrome/keyboard/key', { keys: k })
    await post('打字', '/chrome/keyboard/type', { text: 'Hello, World! 中文😀 "`~|\\{}<>?' })
    await post('打字 換行與定位', '/chrome/keyboard/type', { text: 'a\tb\nc' })
    await post('打字 組合字元', '/chrome/keyboard/type', { text: 'e\u0301👨‍👩‍👧' })
    await post('打字 250 字', '/chrome/keyboard/type', { text: 'xy '.repeat(83) })

    for (const [name, script] of Object.entries(SCRIPTS)) await post(`evaluate ${name}`, '/chrome/evaluate', { script }, bare)

    await post('截圖', '/chrome/screenshot', undefined, bare)
    const shape = async () => (await ask('POST', '/chrome/evaluate', { script: '[innerWidth, innerHeight]' })).json.result
    const shot = (await ask('POST', '/chrome/screenshot')).raw
    const png = Buffer.from(shot.image, 'base64')
    rec('截圖寬高等於頁面', isDeepStrictEqual([png.readUInt32BE(16), png.readUInt32BE(20)], await shape()))

    await post('離開確認：導頁', '/chrome/navigate', { url: `${url}/hold` }, bare)
    await post('離開確認：點擊使頁面有操作', '/chrome/mouse/click', { x: 100, y: 70 }, bare)
    await post('離開確認：離開', '/chrome/navigate', { url: `${url}/p2` }, bare)

    await post('格式不合', '/chrome/mouse/click', { x: 'a', y: 1 }, bare)
    await post('evaluate 逾時', '/chrome/evaluate', { script: 'new Promise(() => {})' }, bare)
    await post('evaluate 期間換頁', '/chrome/evaluate', { script: 'location.href = location.origin + "/p2"; new Promise(() => {})' }, bare)
    await post('取代', '/chrome/open', { url: `${url}/p2`, mode: 'replace', opt: { disableSandbox: true } }, bare)
    await post('取代：連不上', '/chrome/open', { url: 'http://127.0.0.1:9/', mode: 'replace', opt: { disableSandbox: true } }, bare)
    await post('開啟：導頁失敗', '/chrome/open', { url: 'http://127.0.0.1:1/' }, bare)
    await step('結束', 'DELETE', '/chrome', undefined, bare)
    await step('再次結束', 'DELETE', '/chrome', undefined, bare)
    await step('結束後查詢', 'GET', '/chrome', undefined, bare)
    for (const [route, body] of [['screenshot'], ['navigate', { url: `${url}/t` }], ['evaluate', { script: '1' }], ['mouse/click', { x: 1, y: 1 }], ['keyboard/key', { keys: 'a' }], ['keyboard/type', { text: 'a' }]]) {
        await post(`結束後 ${route}`, `/chrome/${route}`, body, bare)
    }
    if (closePage) await closePage()
}

const genAsk = (port) => async (method, route, body) => {
    const res = await fetch(`http://127.0.0.1:${port}${route}`, { method, headers: { 'authorization': `Bearer ${TOKEN}`, 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) })
    const raw = await res.json()
    const json = { ...raw }
    if (json.createdAt) json.createdAt = '<時刻>'
    if (json.image) json.image = '<圖>'
    return { status: res.status, json, raw }
}

const fdTmp = fs.mkdtempSync(path.join(os.tmpdir(), 'parity-'))
const pages = await servePages({
    '/t': PAGE,
    '/p2': '<title>p2</title>two',
    '/hold': HOLD,
    '/csp': { html: CSP, headers: { 'content-security-policy': 'default-src \'self\'; script-src \'self\'' } },
    '/go': { status: 302, headers: { location: '/p2' } },
    '/204': { status: 204 },
})
const results = {}
const genRec = (driver) => (name, r) => {
    if (r && r.raw) delete r.raw
    results[name] = { ...results[name], [driver]: r }
}
const ms = {}
const quiet = { backend: { getMemoryInfo: async () => null }, auditLog: false, funLog: process.env.DEBUG ? console.log : () => {} }

let shape
{
    const t = Date.now()
    const server = await WScreenctl({ port: 8843, token: TOKEN, pluginToken: CODE, driver: 'plugin', enableEvaluate: true, ...quiet })
    const { success } = await exportPlugin(path.join(fdTmp, 'ext'), { browser: 'chrome', server: 'http://127.0.0.1:8843', token: CODE })
    const browser = await startBrowser({ fdExt: success })
    await browser.openTab(`${pages.url}/t`)
    const popup = await browser.openPopup()
    await popup.allow({ isEvaluate: true })
    await popup.phase('on')
    const ask = genAsk(8843)
    await sleep(1000) // 警示列出現後頁面變矮
    shape = (await ask('POST', '/chrome/evaluate', { script: '[innerWidth, innerHeight]' })).json.result
    await runAll({ ask, url: pages.url, rec: genRec('plugin') })
    await browser.stop()
    await server.stop({ timeout: 3000 })
    ms.plugin = Date.now() - t
}

// playwright：以容器之 Chromium 充當 Google Chrome；頁面大小與上面相同，翻頁之距離才可比
const fdChrome = '/opt/google/chrome'
fs.mkdirSync(fdChrome, { recursive: true })
if (!fs.existsSync(`${fdChrome}/chrome`)) fs.symlinkSync('/usr/bin/chromium', `${fdChrome}/chrome`)
{
    const t = Date.now()
    const server = await WScreenctl({ port: 8842, token: TOKEN, enableEvaluate: true, fdUserData: path.join(fdTmp, 'ud'), ...quiet })
    const ask = genAsk(8842)
    const r = await ask('POST', '/chrome/open', { url: `${pages.url}/t`, viewport: { width: shape[0], height: shape[1] }, opt: { disableSandbox: true } })
    if (r.status !== 200) throw new Error(`playwright: ${JSON.stringify(r.json)}`)
    await runAll({ ask, url: pages.url, rec: genRec('playwright') })
    await server.stop({ timeout: 3000 })
    ms.playwright = Date.now() - t
}
await pages.close()

// 已知且寫入說明文件之差異：名稱 → 理由
const KNOWN = [
    { why: '有不認得之鍵者一個事件都不送（playwright 先送出其前之鍵才發現）', re: /^按鍵（無效）/, fix: ({ status, json }) => ({ status, json }) },
    { why: '只開啟 http、https、about:blank 與 file', re: /^導頁(後查詢)? about:version$/, fix: () => null },
    { why: 'GET /chrome 另有 driver、plugin 兩鍵', re: /查詢$|^導頁後查詢/, fix: ({ json, ...r }) => ({ ...r, json: { ...json, driver: '', plugin: undefined } }) },
    { why: '錯誤文字之第一行相同，其後之堆疊為各驅動自己之內部框架', re: /^evaluate |^CSP/, fix: ({ json, ...r }) => ({ ...r, json: { ...json, ...(typeof json.error === 'string' ? { error: json.error.split('\n')[0] } : {}), ...(json.result && json.result.stack ? { result: null } : {}) } }) },
]
const clean = (v) => JSON.parse(JSON.stringify(v ?? null))
const diffs = []
const knowns = {}
for (const [name, { playwright, plugin }] of Object.entries(results)) {
    const [a, b] = [clean(playwright), clean(plugin)]
    if (isDeepStrictEqual(a, b)) continue
    const k = KNOWN.find(({ re, fix }) => re.test(name) && isDeepStrictEqual(clean(fix(a)), clean(fix(b))))
    if (k) knowns[k.why] = [...(knowns[k.why] || []), name]
    else diffs.push({ name, playwright: a, plugin: b })
}
if (process.argv[2]) fs.writeFileSync(process.argv[2], JSON.stringify({ results, diffs, knowns }, null, 1))
console.log(`[parity] steps ${Object.keys(results).length}, same ${Object.keys(results).length - diffs.length - Object.values(knowns).flat().length}, known ${Object.values(knowns).flat().length}, different ${diffs.length}; playwright ${ms.playwright} ms, plugin ${ms.plugin} ms`)
for (const [why, names] of Object.entries(knowns)) console.log(`known: ${why}：${names.length} 項`)
for (const d of diffs.slice(0, 60)) console.log(`DIFF ${d.name}\n  playwright ${JSON.stringify(d.playwright).slice(0, 700)}\n  plugin     ${JSON.stringify(d.plugin).slice(0, 700)}`)
process.exit(diffs.length > 0 ? 1 : 0)
