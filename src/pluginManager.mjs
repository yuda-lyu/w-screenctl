import crypto from 'crypto'
import genErr from 'wsemi/src/genErr.mjs'
import getDiag from 'wsemi/src/getDiag.mjs'
import pmKeyMutex from 'wsemi/src/pmKeyMutex.mjs'
import { LIMITS, CLOSE } from './plugin/core/protocol.js'
import failInfo from './util/failInfo.mjs'
import genPluginPage, { genInputState } from './util/pluginPage.mjs'


// 外掛驅動之管理器：取代 ChromeManager 之位置，介面相同（isOpen、snapshot、withPage、open、close、shutdown），路由不因驅動而分支。
//
// 一次只有一個授權（使用者於外掛按下允許之分頁）；代號由此產生，只存於記憶體。操作綁定授權與當時之連線：
// 授權結束或連線中斷時，執行中之操作立即失敗，其後續步驟不再送出，連線恢復後亦不重送（帳本 PLG-05、PLG-06）。

const LIFECYCLE_KEY = 'plugin-lifecycle'
const MS_SHORT = 5000 // 取網址、結束控制
const MS_REPLACE = 10000
const MS_MARGIN = 1000 // 指令之時限由外掛執行；過此時間仍沒有結果才由本端放棄

// 授權結束之原因 → lastError；皆為固定文字
const TEXTS = {
    lost: 'the browser extension is disconnected',
    stopped: 'control was stopped in the browser extension',
    cancelled: 'debugging was cancelled in the browser',
    closed: 'the controlled tab was closed',
    crashed: 'the controlled tab crashed',
    unsupported: 'the controlled tab went to a page that cannot be controlled',
    stopping: 'the server is stopping',
}

// 外掛之失敗代碼 → failInfo 之代碼；不在表上者（FAILED、BAD_COMMAND）為 E_PLUGIN_FAILED。文字皆為本端之固定文字，不採用外掛所附者
const CODES = {
    BAD_URL: 'E_PLUGIN_URL',
    UNSAVED: 'E_PLUGIN_UNSAVED',
    DIALOG: 'E_PLUGIN_DIALOG',
    EVALUATE_OFF: 'E_PLUGIN_EVALUATE',
    TOO_LARGE: 'E_PLUGIN_TOO_LARGE',
    UNREACHABLE: 'E_PLUGIN_UNREACHABLE',
}

const genId = () => crypto.randomBytes(16).toString('hex')
const genClosed = () => Object.assign(new Error('chrome closed'), { chromeState: 'closed' })
const genTimeout = () => Object.assign(new Error('the operation timed out'), { name: 'TimeoutError' })
const genFailed = () => genErr('E_PLUGIN_FAILED', 'the browser extension could not do this')

// 外掛回傳之失敗 → 錯誤。腳本自己之錯誤以原文、與 Playwright 相同之前綴回給請求端，為唯一之例外
function toError({ code, text = '' }) {
    if (code === 'NO_GRANT' || code === 'GONE') return genClosed()
    if (code === 'TIMEOUT') return genTimeout()
    if (code === 'SCRIPT') return new Error(`page.evaluate: ${text}`)
    if (code === 'NET' && /^net::ERR_[A-Z0-9_]+$/.test(text)) return new Error(`page.goto: ${text}`)
    return Object.hasOwn(CODES, code) ? genErr(CODES[code], code) : genFailed()
}

/**
 * 建立外掛驅動之管理器
 *
 * @param {Object} opt
 * @param {Object} opt.link 連線端點，見 pluginLink.mjs
 * @param {Function} opt.record `(event, { ip, ok, code }) => {}` 操作紀錄
 * @param {Boolean} [opt.logDetail]
 * @param {Function} [opt.funLog]
 * @param {Object} [opt.limits=LIMITS] 測試用
 * @returns {{isOpen: Function, snapshot: Function, withPage: Function, open: Function, close: Function, shutdown: Function}}
 */
export default function createPluginManager({ link, record, logDetail, funLog, limits = LIMITS }) {
    const diag = getDiag({ logDetail, funLog }, { safeKeys: ['reason'] })
    const mutex = pmKeyMutex()
    const enqueue = (fn) => mutex(LIFECYCLE_KEY, fn)
    const pending = new Map() // 送出而尚無結果之指令
    let cur = null // 目前之授權；連線中斷期間 peer 為 null
    let lastError = null
    let isStopping = false
    let nId = 0

    const isOpen = () => cur !== null && cur.peer !== null

    // ── 指令 ─────────────────────────────────────────────

    const failPending = () => {
        for (const { reject, timer } of pending.values()) {
            clearTimeout(timer)
            reject(genClosed())
        }
        pending.clear()
    }

    // 送出一則指令。grant、peer 為操作開始當時者：其後換了授權或連線者不送
    const send = ({ grant, peer }, op, args, ms) => new Promise((resolve, reject) => {
        if (cur !== grant || grant.peer !== peer) return reject(genClosed())
        nId += 1
        const id = nId
        const timer = setTimeout(() => {
            pending.delete(id)
            reject(genTimeout()) // 晚到之結果查無此號，即丟棄
        }, ms + MS_MARGIN)
        pending.set(id, { resolve, reject, timer, peer })
        peer.send({ type: 'cmd', id, grant: grant.id, op, args, ms })
    })

    const onResult = (peer, { id, isOk, value, code, text }) => {
        const p = pending.get(id)
        if (!p || p.peer !== peer) return
        pending.delete(id)
        clearTimeout(p.timer)
        if (isOk) p.resolve(value)
        else p.reject(toError({ code, text }))
    }

    // ── 授權 ─────────────────────────────────────────────

    const begin = (id, peer, url) => {
        if (cur) clearTimeout(cur.timer)
        cur = { id, peer, ip: peer.ip, url, createdAt: new Date().toISOString(), timer: null, input: genInputState() }
        lastError = null
        failPending() // 前一個授權之指令
    }

    // reason 為 released 者是請求端要求結束，不留 lastError
    const end = (reason) => {
        const g = cur
        cur = null
        clearTimeout(g.timer)
        lastError = TEXTS[reason] || null
        record('end', { ip: g.ip, ok: true, code: reason.toUpperCase() })
        failPending()
    }

    // 由伺服器結束：先告知外掛
    const endByServer = (reason) => {
        if (cur.peer) cur.peer.send({ type: 'end', grant: cur.id, reason })
        end(reason)
    }

    const onGrant = (peer, { url }) => {
        if (isStopping) return peer.send({ type: 'refused' })
        if (cur) endByServer('replaced')
        begin(genId(), peer, url)
        record('grant', { ip: peer.ip, ok: true })
        peer.send({ type: 'granted', grant: cur.id })
    }

    const onResume = (peer, { grant, url }) => {
        if (isStopping || !cur || cur.id !== grant) return peer.send({ type: 'refused' })
        const old = cur.peer
        if (old && old !== peer) old.close(CLOSE.SUPERSEDED)
        clearTimeout(cur.timer)
        failPending()
        Object.assign(cur, { peer, ip: peer.ip, url, input: genInputState() }) // 中斷時外掛已放開全部按鍵
        lastError = null
        peer.send({ type: 'granted', grant })
    }

    const onMessage = (peer, msg) => {
        if (msg.type === 'result') return onResult(peer, msg)
        if (msg.type === 'grant') return onGrant(peer, msg)
        if (msg.type === 'resume') return onResume(peer, msg)
        if (!cur || cur.peer !== peer || cur.id !== msg.grant) return // 已不是受控分頁者
        if (msg.type === 'url') cur.url = msg.url
        else if (msg.type === 'end') end(msg.reason)
    }

    const onClose = (peer) => {
        if (!cur || cur.peer !== peer) return
        const g = cur
        g.peer = null
        lastError = TEXTS.lost
        failPending()
        g.timer = setTimeout(() => {
            if (cur === g) end('lost')
        }, limits.msLost)
        g.timer.unref()
    }

    // 含直接呼叫 server.stop() 者：先告知外掛，外掛才不會當成中斷而一再重連
    const onStop = () => {
        if (cur) endByServer('stopping')
    }

    link.on({ onMessage, onClose, onStop })

    // ── 對外 ─────────────────────────────────────────────

    const snapshot = () => {
        const peer = isOpen() ? cur.peer : link.peers().at(-1)
        const { browser = null, version = null, input = null, evaluate = null } = peer ? peer.info : {}
        return {
            ...(isOpen() ? { state: 'open', url: cur.url, createdAt: cur.createdAt } : { state: 'closed', ...(lastError ? { lastError } : {}) }),
            driver: 'plugin',
            plugin: { connected: peer !== undefined, browser, version, input, evaluate },
        }
    }

    const withPage = async (fn) => {
        if (!isOpen()) throw genClosed()
        const grant = cur
        const bound = { grant, peer: grant.peer }
        return fn({ page: genPluginPage({ grant, platform: bound.peer.info.platform, send: (op, args, ms) => send(bound, op, args, ms) }) })
    }

    // 開啟時之導頁：失敗不算開啟失敗，同 ChromeManager；控制已結束者除外
    const goto = async (page, url) => {
        try {
            await page.goto(url)
            return { gotoOk: true, gotoError: null }
        }
        catch (err) {
            if (err.chromeState) throw err
            const { error } = failInfo(err)
            diag('[w-screenctl] goto failed', { reason: error }, () => err, 'error')
            return { gotoOk: false, gotoError: error }
        }
    }

    // 另開一頁接手。授權換過去之前失敗者，由外掛關掉新分頁，原分頁維持受控；沒有得到結果者不知換過去沒有，結束控制
    const replace = async () => {
        const grant = cur
        const { peer } = grant
        const next = genId()
        let r
        try {
            r = await send({ grant, peer }, 'replace', { next }, MS_REPLACE)
        }
        catch (err) {
            if (err.name === 'TimeoutError' && cur === grant) {
                end('lost')
                peer.close(CLOSE.DONE)
            }
            throw err
        }
        if (cur !== grant) throw genClosed()
        begin(next, peer, typeof r?.url === 'string' ? r.url : '')
    }

    const open = ({ url, mode } = {}) => enqueue(async () => {
        if (isStopping) throw genClosed()
        const isReplace = mode === 'replace'
        try {
            if (!isOpen()) throw genClosed()
            if (isReplace) await replace()
            return await withPage(async ({ page }) => {
                if (!isReplace) await page.loadUrl()
                const r = url && url !== page.url() ? await goto(page, url) : { gotoOk: true, gotoError: null }
                return { state: 'open', url: page.url(), reused: !isReplace, ...r }
            })
        }
        catch (err) {
            if (!err.chromeState) throw err
            // 其他路由之 after_recovery 意為先 open 恢復，open 自己不可回它：沒有受控分頁者須由使用者允許，中斷期間者可再試
            throw cur ? genErr('E_PLUGIN_BREAK', TEXTS.lost) : genErr('E_PLUGIN_NO_TAB', 'no tab is allowed')
        }
    })

    const close = () => enqueue(async () => {
        if (!isOpen()) {
            if (cur) end('lost') // 中斷期間：其後之續行一律拒絕
            return { closed: false, reason: 'closed' }
        }
        const grant = cur
        // 結果只表示外掛已放開：沒有得到者，控制於本端仍結束，其後之指令與續行皆不受理
        await send({ grant, peer: grant.peer }, 'close', {}, MS_SHORT).catch(() => {})
        if (cur === grant) end('released')
        lastError = null
        return { closed: true }
    })

    const shutdown = () => {
        isStopping = true
        return enqueue(async () => {
            link.stop()
            return { shutdown: true }
        })
    }

    return { isOpen, snapshot, withPage, open, close, shutdown }
}
