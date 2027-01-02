// 失敗之分類：把任意之拒絕值轉為 { code, status, retry, error }，為本套件唯一之分類處
//
// error 會送給請求端，故一律為固定文字，不帶例外原文（可能含網址、路徑、頁面文字、所輸入之文字）；原文只進伺服端紀錄。
// 分類只看錯誤之標記（code、name、chromeState）與文字之開頭，不在全文搜尋關鍵字：
// 網址、鍵名、頁面文字含 timeout、closed 等字樣者，不因此被當成逾時或 Chrome 已關閉。
// 文字取自 playwright-core 與 w-playwright 之現行版本，升級 w-playwright 時須重查（帳本 FAIL-01）。

import { errText } from './errText.mjs'

// 可原樣送出之固定文字（全文相等才算）：皆為程式常數，不含輸入值與路徑
const FIXED_TEXTS = new Set([
    'cannot create user data folder',
    // w-playwright
    'browser launch failed',
    'browser launch timed out',
    'browser launch hook failed',
    'unsupported environment: PWDEBUG',
    'unsupported environment: SELENIUM_REMOTE_URL',
    'logon guard: bad password attempts unreadable, launch refused',
    'logon guard: bad password attempts not zero, launch refused',
    // src/backend/bkLinux.mjs
    'xdotool failed',
    'xdotool unavailable',
    'xdotool timeout',
    'import failed',
    'import unavailable',
    'import timeout',
])

// Playwright 於文字前所加之 `<物件>.<方法>: `，可有可無
const API = '(?:[A-Za-z]+\\.[A-Za-z]+: )?'
const RE_CLOSED = new RegExp(`^(?:chrome closed$|${API}(?:Target page, context or browser has been closed|Target crashed|Page crashed|Page has been closed|Navigation failed because page |Execution context was destroyed))`)
const RE_UNKNOWN_KEY = new RegExp(`^(?:${API}Unknown key: |xdotoolToAhk: )`)
const RE_NET = /^page\.goto: (net::ERR_[A-Z0-9_]+)(?=\s|$)/
// 本套件自己之逾時文字（wsemi pmTimeout）：`<名稱> timeout[<N>ms]`，名稱皆為程式常數
const RE_OWN_TIMEOUT = /^[A-Za-z./-]{1,60} timeout\[\d+ms\]$/

// 本套件自己拋出之固定失敗，依 code 查表：名額（src/util/genLane.mjs）、關閉 Chrome（src/chromeManager.mjs）、外掛驅動（src/pluginManager.mjs）
// E_LANE_LEFT 沒有人會收到回覆；狀態碼不用 5xx：請求結束後才拋出之 5xx 會被當成伺服器端之問題而寫主控台
const OWN_INFOS = {
    E_LANE_BUSY: { code: 'BUSY', status: 503, retry: 'after_1s', error: 'too many operations are waiting' },
    E_LANE_TIMEOUT: { code: 'QUEUE_TIMEOUT', status: 503, retry: 'after_1s', error: 'the operation did not start in time' },
    E_LANE_STOP: { code: 'STOPPING', status: 503, retry: 'after_1s', error: 'the server is stopping' },
    E_LANE_LEFT: { code: 'ABORTED', status: 499, retry: 'never', error: 'the caller left before the operation started' },
    E_CLOSE_FAILED: { code: 'CLOSE_FAILED', status: 500, retry: 'never', error: 'failed to close chrome' },
    E_PLUGIN_NO_TAB: { code: 'CHROME_NOT_OPEN', status: 503, retry: 'never', error: 'no browser tab is allowed: the user must open the w-screenctl extension in the browser and press "Allow control of this tab"' },
    E_PLUGIN_BREAK: { code: 'CHROME_NOT_OPEN', status: 503, retry: 'after_1s', error: 'the browser extension is disconnected' },
    E_PLUGIN_EVALUATE: { code: 'EVALUATE_DISABLED', status: 403, retry: 'never', error: 'forbidden: the user must tick "Allow running code" in the browser extension' },
    E_PLUGIN_URL: { code: 'UNKNOWN', status: 500, retry: 'never', error: 'the browser extension does not open this kind of address' },
    E_PLUGIN_UNSAVED: { code: 'UNKNOWN', status: 500, retry: 'never', error: 'the page has unsaved changes made before control was allowed; it was not left' },
    E_PLUGIN_DIALOG: { code: 'UNKNOWN', status: 500, retry: 'never', error: 'a dialog opened by the user is waiting for an answer in the controlled tab' },
    E_PLUGIN_TOO_LARGE: { code: 'UNKNOWN', status: 500, retry: 'never', error: 'the result is too large' },
    E_PLUGIN_UNREACHABLE: { code: 'UNKNOWN', status: 500, retry: 'never', error: 'this position is inside an embedded frame that cannot be operated' },
    E_PLUGIN_FAILED: { code: 'UNKNOWN', status: 500, retry: 'never', error: 'the operation failed' },
}

// 讀取標記：拒絕值可能是原始值，或讀取即拋錯之物件（getter、已撤銷之 Proxy），皆視為沒有
function read(err, key) {
    try {
        return err?.[key]
    }
    catch {
        return undefined
    }
}

function unknownText(text, code) {
    if (FIXED_TEXTS.has(text)) return text
    if (code === 'E_PW_VERSION') return 'playwright-core version does not match w-playwright' // 原文帶版本號
    const net = RE_NET.exec(text)
    return net ? `navigation failed: ${net[1]}` : 'the operation failed'
}

/**
 * 失敗之分類
 *
 * @param {*} err 任意之拒絕值
 * @param {Object} [opt={}]
 * @param {Boolean} [opt.isOpen=true] 捕捉當下 Chrome 是否仍開啟；只有經 withPage 之頁面路由須給，其餘不受 Chrome 開啟與否影響
 * @returns {{code: String, status: Integer, retry: String, error: String}}
 */
export default function failInfo(err, { isOpen = true } = {}) {
    const code = read(err, 'code')
    if (typeof code === 'string' && Object.hasOwn(OWN_INFOS, code)) return { ...OWN_INFOS[code] }

    const text = errText(err)
    if (read(err, 'chromeState') || !isOpen || RE_CLOSED.test(text)) {
        return { code: 'CHROME_NOT_OPEN', status: 503, retry: 'after_recovery', error: 'chrome is not open' }
    }
    if (code === 'TIMEOUT' || code === 'E_LAUNCH_TIMEOUT' || read(err, 'name') === 'TimeoutError') {
        const isOwn = FIXED_TEXTS.has(text) || (code === 'TIMEOUT' && RE_OWN_TIMEOUT.test(text))
        return { code: 'TIMEOUT', status: 504, retry: 'after_1s', error: isOwn ? text : 'the operation timed out' }
    }
    if (RE_UNKNOWN_KEY.test(text)) {
        return { code: 'VALIDATION', status: 400, retry: 'never', error: '"keys" has an unknown key name' }
    }
    return { code: 'UNKNOWN', status: 500, retry: 'never', error: unknownText(text, code) }
}

/**
 * 執行頁內腳本之失敗，是否為腳本自己之錯誤
 *
 * 本套件自己之失敗（OWN_INFOS）、本套件之逾時（code 為 TIMEOUT）與 Chrome 已關閉以外者皆是。腳本可拋出名為 TimeoutError 或含任何文字之錯誤，故不看 name 與其餘文字
 *
 * @param {*} err 任意之拒絕值
 * @param {Object} info failInfo 對同一拒絕值之結果
 * @returns {Boolean}
 */
export function isScriptError(err, info) {
    if (Object.hasOwn(OWN_INFOS, read(err, 'code'))) return false
    return ['UNKNOWN', 'VALIDATION'].includes(info.code) || (info.code === 'TIMEOUT' && read(err, 'code') !== 'TIMEOUT')
}
