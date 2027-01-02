// 外掛驅動之狀態轉換實測（帳本 PLG-05、PLG-06、PLG-09）：以完整 Chromium 與匯出之外掛，逐一造出各種轉換並核對結果
//
// 只於 Linux 容器內執行：`WSCREENCTL_E2E_PLUGIN=1 node test/tools/pluginStates.mjs <段> …`；任一項不符者以離開碼 1 結束。段：
// - switch：打字與拖曳途中換授權、兩個分頁先後允許、被另一個瀏覽器取代者重連
// - gap：中斷 50 秒後接續、中斷逾 60 秒（約 80 秒）
// - restart：伺服器重新啟動、背景程式被收掉、分頁崩潰、瀏覽器重新啟動
// - fake：假伺服器佔住該埠
// - window：背景分頁、另一視窗在前、使用者於指令執行中操作、切換分頁。須有 DISPLAY（`xvfb-run -a -s '-screen 0 1280x900x24'`）
// - cancel：使用者於指令執行中關閉分頁、分頁崩潰、按警示列之「取消」。須有 DISPLAY，同上
import './noWinBackend.mjs'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { WebSocketServer } from 'ws'
import exportPlugin from '../../src/exportPlugin.mjs'
import { isE2ePlugin, startBrowser, servePages, sleep, until } from './pluginBrowser.mjs'
import { openDisplay } from './xDisplay.mjs'

if (!isE2ePlugin()) {
    console.log('only runs in a Linux container with WSCREENCTL_E2E_PLUGIN=1')
    process.exit(2)
}
const { default: WScreenctl } = await import('../../src/WScreenctl.mjs')

const TOKEN = 'caller-0123456789abcdef'
const CODE = 'pairing-code-0123456789'
const LONG = 'abcdefghij'.repeat(1000)
const PAGE = (title) => `<!doctype html><title>${title}</title><style>body{margin:0}</style>
<textarea id=i style="position:absolute;left:20px;top:20px;width:400px;height:80px"></textarea>
<div id=m style="position:absolute;left:20px;top:200px;width:600px;height:200px;background:#ccc"></div>
<script>
n = { keydown: 0, keyup: 0, mousedown: 0, mouseup: 0, mousemove: 0, click: 0 }
for (const t in n) addEventListener(t, () => { n[t] += 1 }, true)
</script>`

const fdTmp = fs.mkdtempSync(path.join(os.tmpdir(), 'states-'))
const pages = await servePages({ '/a': PAGE('first'), '/b': PAGE('second'), '/c': PAGE('third') })
const msStart = Date.now()
let nBad = 0
let nAll = 0

const check = (label, actual, expected) => {
    const isOk = JSON.stringify(actual) === JSON.stringify(expected)
    nAll += 1
    if (!isOk) nBad += 1
    console.log(`${String(Math.round((Date.now() - msStart) / 100) / 10).padStart(5)} ${isOk ? 'ok ' : 'BAD'} ${label}: ${JSON.stringify(actual)}${isOk ? '' : ` expected ${JSON.stringify(expected)}`}`)
}

const genAsk = (port) => async (method, route, body) => {
    const t = Date.now()
    const res = await fetch(`http://127.0.0.1:${port}${route}`, { method, headers: { 'authorization': `Bearer ${TOKEN}`, 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) })
    return { status: res.status, ms: Date.now() - t, ...await res.json() }
}
const startServer = (port) => WScreenctl({ port, token: TOKEN, pluginToken: CODE, driver: 'plugin', enableEvaluate: true, auditLog: false, funLog: () => {}, backend: { getMemoryInfo: async () => null } })

let nExt = 0
const exportTo = async (port) => {
    nExt += 1
    const r = await exportPlugin(path.join(fdTmp, `ext${nExt}`), { browser: 'chrome', server: `http://127.0.0.1:${port}`, token: CODE })
    if (r.error) throw new Error(r.error)
    return r.success
}

// 一個伺服器、一個瀏覽器，第一頁已受控
const startAll = async (port, { portPlugin = port, portDebug = 9333, isHeadless = true } = {}) => {
    const ask = genAsk(port)
    const server = await startServer(port)
    const browser = await startBrowser({ fdExt: await exportTo(portPlugin), portDebug, isHeadless })
    const tab = await browser.openTab(`${pages.url}/a`)
    const popup = await browser.openPopup()
    await popup.allow({ isEvaluate: true })
    await popup.phase('on')
    const isControlled = (isOpen = true) => until(async () => (await ask('GET', '/chrome')).state === (isOpen ? 'open' : 'closed'), `controlled ${isOpen}`, 90000)
    return { ask, server, browser, tab, popup, isControlled }
}
const stopAll = async ({ server, browser }) => {
    await browser.stop()
    await server.stop({ timeout: 2000 })
}

// 可切斷之中繼：切斷後新連線一律立即關閉
const startRelay = async (port, portTo) => {
    const socks = new Set()
    let isCut = false
    const relay = net.createServer((a) => {
        if (isCut) return a.destroy()
        const b = net.connect(portTo, '127.0.0.1')
        for (const [s, o] of [[a, b], [b, a]]) {
            socks.add(s)
            s.on('error', () => {})
            s.on('close', () => {
                socks.delete(s)
                o.destroy()
            })
        }
        a.pipe(b).pipe(a)
    })
    await new Promise((resolve) => relay.listen(port, '127.0.0.1', resolve))
    return {
        cut: () => {
            isCut = true
            for (const s of socks) s.destroy()
        },
        restore: () => {
            isCut = false
        },
        close: () => {
            for (const s of socks) s.destroy()
            return new Promise((resolve) => relay.close(resolve))
        },
    }
}

const count = (tab) => tab.run('({ ...n, length: i.value.length })')
// 數到不再增加為止，回傳最後之計數
const settle = async (tab) => {
    let a = await count(tab)
    for (;;) {
        await sleep(300)
        const b = await count(tab)
        if (JSON.stringify(a) === JSON.stringify(b)) return b
        a = b
    }
}

const SECTIONS = {

    async switch() {
        const s = await startAll(8850)
        const { ask, browser, tab, popup } = s

        // 打字途中，使用者於另一個分頁按下允許
        await ask('POST', '/chrome/mouse/click', { x: 100, y: 40 })
        const second = await browser.openTab(`${pages.url}/b`)
        const typing = ask('POST', '/chrome/keyboard/type', { text: LONG })
        await until(async () => (await count(tab)).length > 50, 'typing')
        await popup.allow()
        const r = await typing
        check('typing while another tab is allowed', [r.status, r.code], [503, 'CHROME_NOT_OPEN'])
        await popup.phase('on')
        const a = await settle(tab)
        check('first tab: stopped halfway, every pressed key released', [a.length > 0 && a.length < LONG.length, a.keydown - a.keyup], [true, 0])
        const b = await settle(second)
        check('new tab received nothing of it', [b.keydown, b.length], [0, 0])
        check('the new tab is controlled', (await ask('GET', '/chrome')).url, `${pages.url}/b`)
        check('a command goes to the new tab only', [(await ask('POST', '/chrome/mouse/click', { x: 100, y: 40 })).status, (await count(second)).click, (await count(tab)).click - a.click], [200, 1, 0])

        // 拖曳途中，使用者於第一個分頁按下允許。頁面處理按下時停 1.5 秒，使換授權落在按住期間
        await second.run('addEventListener("mousedown", () => { const t = Date.now(); while (Date.now() - t < 1500); }, { once: true })')
        await tab.activate()
        const before = await count(tab)
        const dragging = ask('POST', '/chrome/mouse/drag', { fromX: 50, fromY: 250, toX: 500, toY: 350 })
        await sleep(300)
        await popup.allow()
        const d = await dragging
        check('dragging while another tab is allowed', [d.status, d.code], [503, 'CHROME_NOT_OPEN'])
        await until(async () => (await ask('GET', '/chrome')).url === `${pages.url}/a`, 'the first tab controlled')
        const held = await settle(second)
        check('the tab left: the button is released', held.mousedown - held.mouseup, 0)
        const after = await settle(tab)
        check('the tab taken: received nothing of it', [after.mousedown - before.mousedown, after.mouseup - before.mouseup], [0, 0])

        // 另一個瀏覽器取代；被取代者於中斷期間不知情，重連即被拒
        const relay = await startRelay(8851, 8850)
        const other = await startBrowser({ fdExt: await exportTo(8851), portDebug: 9334 })
        await other.openTab(`${pages.url}/c`)
        const popOther = await other.openPopup()
        await popOther.allow({ isEvaluate: true })
        await popOther.phase('on')
        const v = await popup.phase('idle')
        check('the first browser is told', v.error, 'Another tab took over the control.')
        check('the second browser is controlled', (await ask('GET', '/chrome')).url, `${pages.url}/c`)
        relay.cut()
        await popOther.phase('lost')
        await popup.allow()
        await popup.phase('on')
        relay.restore()
        const w = await popOther.phase('idle', 15000)
        check('the replaced one reconnects and is refused', w.error, 'The server no longer knows the earlier permission. Allow again.')
        check('the control stays with the latest', (await ask('GET', '/chrome')).url, `${pages.url}/a`)
        await other.stop()
        await relay.close()
        await stopAll(s)
    },

    async gap() {
        const one = async (port, portDebug, ms) => {
            const relay = await startRelay(port + 1, port)
            const s = await startAll(port, { portPlugin: port + 1, portDebug })
            const { ask, tab, popup } = s
            const name = `cut ${ms / 1000} s`
            const { createdAt } = await ask('GET', '/chrome')
            await ask('POST', '/chrome/mouse/click', { x: 100, y: 40 })
            const typing = ask('POST', '/chrome/keyboard/type', { text: LONG })
            await until(async () => (await count(tab)).length > 50, 'typing')
            relay.cut()
            const t = Date.now()
            const r = await typing
            check(`${name}: the running command fails at once`, [r.status, r.code, Date.now() - t < 1000], [503, 'CHROME_NOT_OPEN', true])
            const g = await ask('GET', '/chrome')
            check(`${name}: meanwhile`, [g.state, g.lastError, g.plugin.connected], ['closed', 'the browser extension is disconnected', false])
            const o = await ask('POST', '/chrome/open', {})
            check(`${name}: open meanwhile`, [o.status, o.code, o.retry], [503, 'CHROME_NOT_OPEN', 'after_1s'])
            check(`${name}: the popup`, (await popup.phase('lost')).text, 'Connection lost, reconnecting')
            const a = await settle(tab)
            check(`${name}: every pressed key released`, a.keydown - a.keyup, 0)
            await sleep(ms - (Date.now() - t))
            relay.restore()
            if (ms < 60000) {
                await until(async () => (await ask('GET', '/chrome')).state === 'open', 'resumed', 9000)
                const b = await ask('GET', '/chrome')
                check(`${name}: resumed, same start`, [b.createdAt, b.url], [createdAt, `${pages.url}/a`])
                check(`${name}: nothing was sent again`, (await settle(tab)).length, a.length)
                check(`${name}: works again`, [(await ask('POST', '/chrome/keyboard/type', { text: 'Z' })).status, (await count(tab)).length], [200, a.length + 1])
            }
            else {
                const v = await popup.phase('idle', 15000)
                check(`${name}: the extension ended the control`, v.error, 'The server has been away too long and the control ended. Allow again.')
                const c = await ask('POST', '/chrome/open', {})
                check(`${name}: open`, [c.status, c.code, c.retry], [503, 'CHROME_NOT_OPEN', 'never'])
                check(`${name}: the tab is no longer debugged`, (await s.browser.targets()).find((x) => x.url === `${pages.url}/a`).attached, true) // 只剩測試自己之連線
            }
            await stopAll(s)
            await relay.close()
        }
        await Promise.all([one(8852, 9333, 50000), one(8854, 9334, 62000)])
    },

    async restart() {
        const s = await startAll(8856)
        const { ask, browser, tab, popup } = s

        // 背景程式被瀏覽器收掉後再起
        const { createdAt } = await ask('GET', '/chrome')
        const worker = (await browser.targets()).find((t) => t.type === 'service_worker')
        await browser.cdp.send('Target.closeTarget', { targetId: worker.targetId })
        await until(async () => (await ask('GET', '/chrome')).state === 'closed', 'the worker stopped', 30000)
        // 彈出頁每 0.5 秒取一次狀態，即會使其再起
        await until(async () => (await ask('GET', '/chrome')).state === 'open', 'resumed', 30000)
        check('worker stopped: resumed, same start', (await ask('GET', '/chrome')).createdAt, createdAt)
        check('worker stopped: works again', [(await ask('POST', '/chrome/mouse/click', { x: 100, y: 40 })).status, (await count(tab)).click], [200, 1])

        // 伺服器重新啟動
        await s.server.stop({ timeout: 2000 })
        const v = await popup.phase('idle')
        check('server stopped: the popup', v.error, 'The server stopped.')
        s.server = await startServer(8856)
        await sleep(6000)
        check('server restarted: not controlled until allowed', [(await ask('GET', '/chrome')).state, (await ask('POST', '/chrome/open', {})).retry], ['closed', 'never'])
        await popup.allow()
        await popup.phase('on')
        check('allowed again without pairing again', (await ask('GET', '/chrome')).state, 'open')

        // 分頁崩潰
        const third = await browser.openTab(`${pages.url}/c`)
        await popup.allow()
        await until(async () => (await ask('GET', '/chrome')).url === `${pages.url}/c`, 'the third tab')
        third.send('Page.crash').catch(() => {})
        await until(async () => (await ask('GET', '/chrome')).state === 'closed', 'crashed')
        check('tab crashed', [(await ask('GET', '/chrome')).lastError, (await popup.phase('idle')).error], ['the controlled tab crashed', 'The controlled tab crashed and the control ended.'])
        await third.close()

        // 瀏覽器重新啟動：設定留著，授權不留
        await tab.activate()
        await popup.allow()
        await popup.phase('on')
        const fdProfile = fs.mkdtempSync(path.join(fdTmp, 'profile-'))
        await browser.stop()
        await until(async () => (await ask('GET', '/chrome')).state === 'closed', 'the browser closed')
        check('browser closed', typeof (await ask('GET', '/chrome')).lastError, 'string')
        const fdExt = await exportTo(8856)
        const b1 = await startBrowser({ fdExt, fdProfile })
        await b1.openTab(`${pages.url}/a`)
        const p1 = await b1.openPopup()
        await p1.allow()
        await p1.phase('on')
        await b1.stop()
        const b2 = await startBrowser({ fdExt, fdProfile })
        await b2.openTab(`${pages.url}/a`)
        const p2 = await b2.openPopup()
        await sleep(1500)
        check('browser restarted: not controlled, settings kept', [(await p2.view()).phase, await p2.run('document.getElementById("token").placeholder'), (await ask('GET', '/chrome')).state], ['idle', '•••••••• saved', 'closed'])
        await b2.stop()
        await s.server.stop({ timeout: 2000 })
    },

    async fake() {
        const got = []
        const wss = new WebSocketServer({ port: 8858, host: '127.0.0.1' })
        const replies = []
        wss.on('connection', (ws, req) => {
            got.push(JSON.stringify([req.url, req.headers]))
            ws.on('message', (m) => {
                got.push(m.toString())
                // 不知配對碼者：證明填假的，並直接下指令
                ws.send(JSON.stringify({ type: 'hello', version: 1, nonce: '0'.repeat(64), proof: '0'.repeat(64) }))
                ws.send(JSON.stringify({ type: 'granted', grant: '0'.repeat(32) }))
                ws.send(JSON.stringify({ type: 'cmd', id: 1, grant: '0'.repeat(32), op: 'navigate', ms: 5000, args: { url: `${pages.url}/b` } }))
            })
            ws.on('close', (code) => replies.push(code))
        })
        const browser = await startBrowser({ fdExt: await exportTo(8858) })
        const tab = await browser.openTab(`${pages.url}/a`)
        const popup = await browser.openPopup()
        await popup.allow({ isEvaluate: true })
        const v = await until(async () => {
            const r = await popup.view()
            return r.error !== '' && r.phase === 'idle' && r
        }, 'the reason')
        await sleep(1000)
        check('fake server: what it received', [got.length, got.slice(1).map((m) => Object.keys(JSON.parse(m))).flat()], [2, ['type', 'protocol', 'nonce']])
        check('fake server: no pairing code, no address of the page', [got.join().includes(CODE), got.join().includes(pages.url)], [false, false])
        check('fake server: closed, command not run, not controlled', [replies.length, await tab.run('document.title'), v.phase], [1, 'first', 'idle'])
        console.log(`    close code ${replies[0]}, popup: ${v.error}`)
        console.log(`    sent: ${got[1]}`)
        await browser.stop()
        wss.close()
    },

    async window() {
        const s = await startAll(8860, { isHeadless: false })
        const { ask, browser, tab } = s
        const d = await openDisplay()
        const works = async (label, t) => {
            const a = await count(t)
            const rs = [
                await ask('POST', '/chrome/mouse/click', { x: 100, y: 40 }),
                await ask('POST', '/chrome/keyboard/type', { text: 'ok' }),
                await ask('POST', '/chrome/mouse/scroll', { x: 100, y: 300, direction: 'down' }),
                await ask('POST', '/chrome/screenshot'),
            ]
            const b = await count(t)
            console.log(`      click, type, scroll, screenshot: ${rs.map((r) => r.ms).join(', ')} ms`)
            check(label, [rs.map((r) => r.status), b.click - a.click, b.length - a.length, rs.every((r) => r.ms < 1500)], [[200, 200, 200, 200], 1, 2, true])
        }
        await works('the tab in front', tab)
        const second = await browser.openTab(`${pages.url}/b`)
        check('the user looks at another tab', await second.run('document.visibilityState'), 'visible')
        await works('the controlled tab in the background', tab)
        const win = await browser.openTab(`${pages.url}/c`, { newWindow: true })
        await works('another window in front', tab)
        await win.close()

        // 指令執行中，使用者切換分頁、在受控分頁內點擊
        await tab.activate()
        await ask('POST', '/chrome/mouse/click', { x: 100, y: 40 })
        await tab.run('i.value = ""')
        const t1 = ask('POST', '/chrome/keyboard/type', { text: LONG.slice(0, 3000) })
        await until(async () => (await count(tab)).length > 50, 'typing')
        await second.activate()
        await sleep(200)
        await tab.activate()
        check('the user switches tabs during typing: all typed', [(await t1).status, await tab.run(`i.value === ${JSON.stringify(LONG.slice(0, 3000))}`)], [200, true])

        await tab.run('i.value = ""')
        const clicks = (await count(tab)).click
        const t2 = ask('POST', '/chrome/keyboard/type', { text: LONG.slice(0, 3000) })
        await until(async () => (await count(tab)).length > 50, 'typing')
        await d.click(300, 450) // 頁面空白處：焦點離開輸入框
        const r2 = await t2
        const c2 = await count(tab)
        check('the user clicks elsewhere in the page during typing: the command goes on, the rest goes where the focus is', [r2.status, c2.click - clicks, c2.length < 3000], [200, 1, true])
        d.close()
        await stopAll(s)
    },

    async cancel() {
        const s = await startAll(8862, { isHeadless: false })
        const { ask, browser, tab, popup } = s
        // 彈出頁每 0.5 秒才更新：先等前一次之結束顯示出來，再允許，並以伺服器所見為準
        const allowFor = async (url) => {
            await popup.phase('idle')
            await popup.allow()
            await until(async () => (await ask('GET', '/chrome')).url === url, `${url} controlled`)
        }
        const d = await openDisplay()

        // 使用者關閉受控分頁
        await ask('POST', '/chrome/mouse/click', { x: 100, y: 40 })
        const t3 = ask('POST', '/chrome/keyboard/type', { text: LONG })
        await sleep(300)
        await tab.close()
        const r3 = await t3
        check('the user closes the tab during typing', [r3.status, r3.code, (await ask('GET', '/chrome')).lastError], [503, 'CHROME_NOT_OPEN', 'the controlled tab was closed'])

        // 受控分頁崩潰
        const third = await browser.openTab(`${pages.url}/c`)
        await allowFor(`${pages.url}/c`)
        await ask('POST', '/chrome/mouse/click', { x: 100, y: 40 })
        const t5 = ask('POST', '/chrome/keyboard/type', { text: LONG })
        await sleep(300)
        third.send('Page.crash').catch(() => {})
        const r5 = await t5
        check('the tab crashes during typing', [r5.status, r5.code, (await ask('GET', '/chrome')).lastError], [503, 'CHROME_NOT_OPEN', 'the controlled tab crashed'])
        // 已崩潰之分頁：不能受控，說明原因而不停在連線中
        await popup.phase('idle')
        await popup.allow()
        await sleep(2000)
        const v = await popup.view()
        check('allowing a crashed tab', [v.phase, v.error], ['idle', 'This page cannot be controlled. Switch to a normal web page and allow again.'])
        await third.close()

        // 警示列之「取消」。同源之分頁可能與崩潰者同一行程，故另開一頁
        const second = await browser.openTab(`${pages.url}/b`)
        await allowFor(`${pages.url}/b`)
        await ask('POST', '/chrome/mouse/click', { x: 100, y: 40 })
        await sleep(1500) // 警示列之動畫
        const t4 = ask('POST', '/chrome/keyboard/type', { text: LONG })
        await until(async () => (await count(second)).length > 50, 'typing')
        await d.click(741, 125)
        const r4 = await t4
        check('the user presses Cancel in the bar during typing', [r4.status, r4.code, (await ask('GET', '/chrome')).lastError], [503, 'CHROME_NOT_OPEN', 'debugging was cancelled in the browser'])
        check('the popup says so', (await popup.phase('idle')).error, 'You pressed Cancel in the bar at the top of the browser, so the control ended.')
        const e = await settle(second)
        check('after Cancel nothing more arrives', e.length < LONG.length, true)
        console.log(`    after Cancel: keydown ${e.keydown}, keyup ${e.keyup}`)
        d.close()
        await stopAll(s)
    },

}

const t = Date.now()
for (const name of process.argv.slice(2)) {
    console.log(`── ${name}`)
    await SECTIONS[name]()
}
await pages.close()
fs.rmSync(fdTmp, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 })
console.log(`[states] ${nAll} checks, ${nBad} BAD, ${Math.round((Date.now() - t) / 1000)} s`)
process.exit(nBad === 0 && nAll > 0 ? 0 : 1)
