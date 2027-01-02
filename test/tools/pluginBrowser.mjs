// 測試輔助：於 Linux 容器內啟動完整 Chromium 並載入匯出之外掛，以真滑鼠、真鍵盤操作彈出頁
//
// 只在容器內使用（帳本 PLG-12）：載入外掛須完整 Chromium，不得用於開發者自己之電腦，以免動到使用者之瀏覽器與桌面。
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import WebSocket from 'ws'

const CHROMIUM = '/usr/bin/chromium'

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

export const until = async (fn, label, ms = 15000) => {
    const t = Date.now()
    for (;;) {
        const r = await fn()
        if (r) return r
        if (Date.now() - t > ms) throw new Error(`no result in ${ms} ms: ${label}`)
        await sleep(20)
    }
}

// 是否可執行：須明示開啟，且為 Linux 容器
export const isE2ePlugin = () => process.env.WSCREENCTL_E2E_PLUGIN === '1' && process.platform === 'linux' && fs.existsSync('/.dockerenv')

// 瀏覽器層級之 CDP 連線；各分頁以 sessionId 區分
async function connectCdp(url) {
    const ws = new WebSocket(url, { perMessageDeflate: false, maxPayload: 256 * 1024 * 1024 })
    await new Promise((resolve, reject) => {
        ws.on('open', resolve)
        ws.on('error', reject)
    })
    let n = 0
    const waits = new Map()
    const listeners = new Set()
    ws.on('message', (data) => {
        const m = JSON.parse(data.toString('utf8'))
        if (!m.id) {
            for (const f of listeners) f(m)
            return
        }
        const w = waits.get(m.id)
        waits.delete(m.id)
        if (m.error) w.reject(new Error(`${w.method}: ${m.error.message}`))
        else w.resolve(m.result)
    })
    ws.on('close', () => {
        for (const w of waits.values()) w.reject(new Error(`${w.method}: browser closed`))
        waits.clear()
    })
    return {
        send: (method, params = {}, sessionId = undefined) => new Promise((resolve, reject) => {
            n += 1
            waits.set(n, { resolve, reject, method })
            ws.send(JSON.stringify({ id: n, method, params, ...(sessionId ? { sessionId } : {}) }))
        }),
        on: (f) => listeners.add(f),
        close: () => ws.terminate(),
    }
}

/**
 * 啟動 Chromium 並載入外掛
 *
 * @param {Object} o
 * @param {String} o.fdExt 外掛資料夾
 * @param {Boolean} [o.isHeadless=true] false 者須有 DISPLAY（如 xvfb-run）
 * @param {Number} [o.scale=1] 螢幕縮放
 * @param {String} [o.fdProfile] 沿用之設定檔夾，未給則新建並於結束時刪除
 * @param {Integer} [o.portDebug=9333]
 * @returns {Promise<Object>}
 */
export async function startBrowser({ fdExt, isHeadless = true, scale = 1, fdProfile, portDebug = 9333, lang = 'en' }) {
    const fd = fdProfile || fs.mkdtempSync(path.join(os.tmpdir(), 'plugin-'))
    const child = spawn(CHROMIUM, [
        ...(isHeadless ? ['--headless=new'] : []),
        '--no-sandbox', '--no-first-run', '--disable-gpu', `--lang=${lang}`, '--window-size=1000,800',
        `--force-device-scale-factor=${scale}`,
        `--remote-debugging-port=${portDebug}`, `--user-data-dir=${fd}`,
        `--disable-extensions-except=${fdExt}`, `--load-extension=${fdExt}`,
        'about:blank',
    ], { stdio: 'ignore', windowsHide: true, env: { ...process.env, LANGUAGE: lang } })
    const exited = new Promise((resolve) => child.on('exit', resolve))

    const getJson = (p) => new Promise((resolve) => {
        http.get({ host: '127.0.0.1', port: portDebug, path: p }, (res) => {
            const cs = []
            res.on('data', (c) => cs.push(c))
            res.on('end', () => resolve(JSON.parse(Buffer.concat(cs).toString('utf8'))))
        }).on('error', () => resolve(null))
    })

    const { webSocketDebuggerUrl } = await until(() => getJson('/json/version'), 'chromium', 30000)
    const cdp = await connectCdp(webSocketDebuggerUrl)
    const targets = async () => (await cdp.send('Target.getTargets')).targetInfos
    const worker = await until(async () => (await targets()).find((t) => t.type === 'service_worker' && t.url.endsWith('/background.js')), 'the extension')
    const extId = new URL(worker.url).hostname

    // 以 CDP 操作之一個分頁；isActive 為 false 者開在背景，使用者正在看的仍是原來那一頁
    const attach = async (targetId) => {
        const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true })
        const send = (method, params) => cdp.send(method, params, sessionId)
        await send('Page.enable')
        await send('Runtime.enable')
        const run = async (expression) => {
            const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: true })
            if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text)
            return r.result.value
        }
        const click = async (x, y) => {
            await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y })
            await send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: 1 })
            await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', buttons: 0, clickCount: 1 })
        }
        return {
            targetId,
            sessionId,
            send,
            run,
            click,
            clickOn: async (selector) => {
                const p = await run(`(() => { const e = document.querySelector(${JSON.stringify(selector)}); e.scrollIntoView({ block: 'nearest' }); const r = e.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2] })()`)
                await click(...p)
            },
            shot: async (o = {}) => Buffer.from((await send('Page.captureScreenshot', { format: 'png', ...o })).data, 'base64'),
            activate: () => cdp.send('Target.activateTarget', { targetId }),
            close: () => cdp.send('Target.closeTarget', { targetId }),
        }
    }
    const openTab = async (url, { isActive = true, newWindow = false } = {}) => {
        const { targetId } = await cdp.send('Target.createTarget', { url, background: !isActive, newWindow })
        const tab = await attach(targetId)
        await until(() => tab.run('document.readyState').then((v) => v === 'complete' || v === 'interactive', () => false), url)
        return tab
    }

    // 彈出頁開在背景分頁：`目前分頁`因此仍是使用者正在看的那一頁，與點工具列圖示開出者相同
    const openPopup = async () => {
        const pop = await openTab(`chrome-extension://${extId}/popup.html`, { isActive: false })
        await pop.send('Emulation.setFocusEmulationEnabled', { enabled: true })
        await until(() => pop.run('document.body.dataset.phase || ""'), 'the popup')
        const type = async (selector, text) => {
            await pop.clickOn(selector)
            await pop.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'a', code: 'KeyA', windowsVirtualKeyCode: 65, modifiers: 2, commands: ['selectAll'] })
            await pop.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'a', code: 'KeyA', windowsVirtualKeyCode: 65, modifiers: 2 })
            await pop.send('Input.insertText', { text })
        }
        const view = () => pop.run('({ phase: document.body.dataset.phase, text: document.getElementById("phaseText").textContent, title: document.getElementById("tabTitle").textContent, error: document.getElementById("error").textContent })')
        const phase = (name, ms) => until(async () => {
            const v = await view()
            return v.phase === name && v
        }, `popup phase ${name}`, ms)
        return {
            ...pop,
            type,
            view,
            phase,
            // 填位址與配對碼、勾選、按下允許
            allow: async ({ server, token, isEvaluate } = {}) => {
                if (server !== undefined) await type('#server', server)
                if (token !== undefined) await type('#token', token)
                if (isEvaluate !== undefined && await pop.run('document.getElementById("evaluate").checked') !== isEvaluate) await pop.clickOn('#evaluate')
                await pop.clickOn('#allow')
            },
            stop: () => pop.clickOn('#stop'),
        }
    }

    const stop = async ({ isKill = false } = {}) => {
        if (isKill) child.kill('SIGKILL')
        else await cdp.send('Browser.close').catch(() => {})
        await Promise.race([exited, sleep(5000).then(() => child.kill('SIGKILL'))])
        cdp.close()
        if (!fdProfile) fs.rmSync(fd, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 })
    }

    return { cdp, extId, targets, attach, openTab, openPopup, stop, child, fdProfile: fd }
}

/**
 * 測試用之頁面伺服器；路徑 → HTML
 *
 * @param {Object} pages
 * @returns {Promise<{url: String, close: Function}>}
 */
export async function servePages(pages) {
    const server = http.createServer((req, res) => {
        const { pathname } = new URL(req.url, 'http://127.0.0.1')
        const page = pages[pathname]
        if (page === undefined) {
            res.writeHead(404)
            return res.end()
        }
        const { html, status = 200, headers = {} } = typeof page === 'string' ? { html: page } : page
        res.writeHead(status, { 'content-type': 'text/html; charset=utf-8', ...headers })
        res.end(html)
    })
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
    return {
        url: `http://127.0.0.1:${server.address().port}`,
        close: () => {
            server.closeAllConnections()
            return new Promise((resolve) => server.close(resolve))
        },
    }
}
