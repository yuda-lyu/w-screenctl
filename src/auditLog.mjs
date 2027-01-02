import crypto from 'crypto'
import fs from 'fs'
import path from 'path'
import maskDiagText from 'wsemi/src/maskDiagText.mjs'
import { errTextMasked } from './util/errText.mjs'
import failCode from './util/failCode.mjs'
import { KEY_NAMES } from './util/keyAlias.mjs'


// 操作紀錄（audit log）：每次經 HTTP 之控制動作與每次被關卡拒絕之請求，各記一行 JSON（JSONL）。
// 隱私原則：參數摘要一律由「白名單欄位」複製而來，絕不展開整個 payload；
// token（Authorization）、/keyboard/type 之文字、/chrome/evaluate 之 script 全文、URL 之查詢字串／片段／帳密、請求本體，一律不記；
// 此外寫入器對「目前的 token 全文」做最後一道清除（不論它經由哪個載體進到紀錄項），Origin／Host 只記通過語法檢查之值。

export const DEFAULT_AUDIT_MAX_BYTES = 5 * 1024 * 1024
export const DEFAULT_AUDIT_KEEP = 5

const MIN_SECRET_LENGTH = 8 // 登錄為須清除之機密之最短長度：更短者不處理（避免誤傷一般字樣）
const REDACTED = '<redacted>' // 機密清除後之字樣
const MAX_PATH = 200 // 端點路徑（使用者可控，截斷）
const MAX_SEGMENT = 24 // 未註冊路徑中，超過此長度的片段視為可能含機敏值而遮蔽
const MAX_URL = 300
const MAX_HEADER = 200 // 被拒絕時附記之 Origin／Host
const MAX_KEYS = 200


function sha256Hex(s) {
    return crypto.createHash('sha256').update(String(s), 'utf8').digest('hex')
}

// 只複製原始型別（數字、布林、短字串）之白名單欄位
function pickPrim(o, keys) {
    const r = {}
    if (!o || typeof o !== 'object') return r
    for (const k of keys) {
        const v = o[k]
        if (typeof v === 'number' || typeof v === 'boolean') r[k] = v
        else if (typeof v === 'string') r[k] = v.slice(0, 32)
    }
    return r
}

/**
 * 網址去除查詢字串、片段與帳密，只留 協定／主機／port／路徑（任何協定皆然，含 about:// 這類帶 authority 之寫法）
 *
 * @param {String} u 網址
 * @returns {String} 無法解析回傳 `<invalid>`
 */
export function stripUrl(u) {
    try {
        const x = new URL(String(u))
        const slashes = x.host || x.protocol === 'file:' ? '//' : ''
        return `${x.protocol}${slashes}${x.host}${x.pathname}`.slice(0, MAX_URL)
    }
    catch {
        return '<invalid>'
    }
}


// ── 鍵名遮蔽 ──
// 修飾鍵（含 shift）；其中除 shift 外者組合時視為快捷鍵
const MODIFIER_KEYS = new Set([
    'ctrl', 'control', 'control_l', 'control_r', 'shift', 'shift_l', 'shift_r', 'alt', 'alt_l', 'alt_r', 'altgr', 'iso_level3_shift',
    'meta', 'meta_l', 'meta_r', 'super', 'super_l', 'super_r', 'win', 'windows', 'cmd', 'command', 'option', 'hyper', 'hyper_l', 'hyper_r',
])
// 具名鍵：系統級按鍵所接受之全部寫法（含 F1~F24，由 keyAlias 之別名表而來，不另抄一份），另加只有頁面級按鍵才有者
const NAMED_KEYS = new Set([
    ...KEY_NAMES,
    'kp_enter', 'iso_left_tab', 'arrowup', 'arrowdown', 'arrowleft', 'arrowright', 'menu', 'contextmenu', 'break', 'clear', 'select', 'help',
])
const NAMED_KEY_RES = [
    /^(kp|numpad)_[a-z_]+$/, // 小鍵盤之具名鍵（kp_add…；數字鍵另視為字元）
    /^(xf86|media|volume|audio|browser)\w*$/, // 多媒體鍵
]
// 這些名稱代表「一個會被打出來的字元」（Playwright 的 KeyA／Digit5、xdotool 的 minus／kp_5…），等同單一可印字元
const CHAR_KEY_RES = [
    /^key[a-z]$/i,
    /^digit\d$/i,
    /^(kp_|numpad)\d$/i,
    /^(minus|plus|equal|comma|period|slash|backslash|semicolon|apostrophe|quote|grave|backquote|bracketleft|bracketright|underscore|asterisk|at|numbersign|dollar|percent|ampersand|exclam|question|colon|less|greater|parenleft|parenright|asciitilde|asciicircum|bar|braceleft|braceright)$/i,
]
const SEGMENTER = typeof Intl !== 'undefined' && Intl.Segmenter ? new Intl.Segmenter(undefined, { granularity: 'grapheme' }) : null

// 使用者看到的「一個字」：以字素（grapheme）計，非 UTF-16 長度（單一 emoji、組合字元、ZWJ 序列都算一個）
function graphemeCount(s) {
    return SEGMENTER ? [...SEGMENTER.segment(s)].length : [...s].length
}

const isShortcutMod = (t) => {
    const l = t.toLowerCase().replace(/_[lr]$/, '')
    return MODIFIER_KEYS.has(l) && l !== 'shift'
}

// 'named'＝具名鍵（原樣記）；'char'＝會打出一個字元；'unknown'＝其他（不是已知鍵名，不記字面）
function kindOfKey(t) {
    if (t === '') return 'named'
    const l = t.toLowerCase()
    if (MODIFIER_KEYS.has(l) || NAMED_KEYS.has(l) || NAMED_KEY_RES.some((r) => r.test(l))) return 'named'
    if (CHAR_KEY_RES.some((r) => r.test(t)) || graphemeCount(t) === 1) return 'char'
    return 'unknown'
}

/**
 * 鍵名遮蔽：已知的具名鍵與快捷鍵（`Enter`、`F5`、`ctrl+a`）原樣記；
 * 單一可印字元（可能是以逐鍵方式輸入之密碼）只記 `<char>`（含 shift 等非快捷修飾鍵者亦同：shift+7 → shift+<char>）；
 * 不是已知鍵名之其他字串（例如被誤送進來的整段文字）只記 `<key>`
 *
 * @param {String} keys 鍵名或組合鍵
 * @returns {String}
 */
export function redactKeys(keys) {
    const s = String(keys).slice(0, MAX_KEYS)
    if (s === '+') return '<char>'
    let mods
    let last
    if (s.endsWith('++')) {
        mods = s.slice(0, -2).split('+')
        last = '+'
    }
    else {
        mods = s.split('+')
        last = mods.pop()
    }
    const shortcut = mods.some(isShortcutMod)
    const outMods = mods.map((m) => (kindOfKey(m) === 'named' ? m : '<key>'))
    const kind = kindOfKey(last)
    const outLast = kind === 'named' ? last : kind === 'char' ? (shortcut ? last : '<char>') : '<key>'
    return [...outMods, outLast].join('+')
}


// 外掛驅動之事件與其代碼：不在表上者不記
const PLUGIN_EVENTS = new Set(['upgrade', 'pair', 'grant', 'end'])

/**
 * 外掛驅動之一筆事件紀錄：只有種類、來源位址、成敗與代碼，不含網址與標題
 *
 * @param {String} event `upgrade`（被拒之連線）、`pair`（配對）、`grant`（使用者允許）、`end`（控制結束）
 * @param {Object} o
 * @param {String} o.ip 來源位址
 * @param {Boolean} o.ok 是否成功
 * @param {String} [o.code] 原因，大寫代碼
 * @returns {Object|null} 種類不在表上者為 null
 */
export function buildPluginEntry(event, { ip, ok, code }) {
    if (!PLUGIN_EVENTS.has(event)) return null
    return { ts: new Date().toISOString(), event: `plugin.${event}`, ip: normIp(ip), ok, ...(/^[A-Z_]{1,40}$/.test(code) ? { code } : {}) }
}


// ── 參數摘要登錄表：key＝`METHOD path`；新增路由必須在此登錄（api-audit 測試會比對路由表），未登錄者預設不記任何參數 ──

const sumMouseClick = (p) => pickPrim(p, ['x', 'y', 'button'])
const sumMouseDblClick = (p) => pickPrim(p, ['x', 'y'])
const sumMouseDrag = (p) => pickPrim(p, ['fromX', 'fromY', 'toX', 'toY', 'button'])
const sumMouseScroll = (p) => pickPrim(p, ['x', 'y', 'direction', 'amount'])
const sumKey = (p) => (typeof p.keys === 'string' ? { keys: redactKeys(p.keys) } : {})
const sumType = (p) => (typeof p.text === 'string' ? { textLen: p.text.length } : {})
const sumNone = () => ({})
const sumNavigate = (p) => (typeof p.url === 'string' ? { url: stripUrl(p.url) } : {})
const sumEvaluate = (p) => (typeof p.script === 'string' ? { scriptLen: p.script.length, scriptSha256: sha256Hex(p.script) } : {})
const sumScreenshot = (p) => (p.region && typeof p.region === 'object' ? { region: pickPrim(p.region, ['x', 'y', 'width', 'height']) } : {})
const sumOpen = (p) => {
    const r = {}
    if (typeof p.url === 'string') r.url = stripUrl(p.url)
    if (typeof p.mode === 'string') r.mode = p.mode.slice(0, 16)
    if (p.window && typeof p.window === 'object') r.window = pickPrim(p.window, ['x', 'y', 'width', 'height'])
    if (p.viewport && typeof p.viewport === 'object') r.viewport = pickPrim(p.viewport, ['width', 'height'])
    if (p.userData !== undefined) r.userData = true // 只記「有指定自訂 profile」，不記路徑
    if (p.opt && typeof p.opt === 'object') r.opt = pickPrim(p.opt, ['headless', 'disableGpu', 'disableSandbox', 'deviceScaleFactor'])
    return r
}

const SUMMARIZERS = {
    'GET /health': sumNone,
    'POST /chrome/open': sumOpen,
    'GET /chrome': sumNone,
    'DELETE /chrome': sumNone,
    'POST /chrome/screenshot': sumNone,
    'POST /chrome/navigate': sumNavigate,
    'POST /chrome/evaluate': sumEvaluate,
    'POST /chrome/mouse/click': sumMouseClick,
    'POST /chrome/mouse/dblclick': sumMouseDblClick,
    'POST /chrome/mouse/drag': sumMouseDrag,
    'POST /chrome/mouse/scroll': sumMouseScroll,
    'POST /chrome/keyboard/key': sumKey,
    'POST /chrome/keyboard/type': sumType,
    'POST /screenshot': sumScreenshot,
    'POST /mouse/click': sumMouseClick,
    'POST /mouse/dblclick': sumMouseDblClick,
    'POST /mouse/drag': sumMouseDrag,
    'POST /mouse/scroll': sumMouseScroll,
    'POST /keyboard/key': sumKey,
    'POST /keyboard/type': sumType,
}

export const AUDIT_ROUTE_KEYS = Object.keys(SUMMARIZERS)

/**
 * 依端點產生「不含機敏內容」之參數摘要
 *
 * @param {String} method HTTP 方法
 * @param {String} routePath 路由路徑
 * @param {Object} payload 已通過驗證之 payload
 * @returns {Object}
 */
export function summarizeParams(method, routePath, payload) {
    const m = String(method).toUpperCase()
    const fn = SUMMARIZERS[`${m === 'HEAD' ? 'GET' : m} ${routePath}`]
    if (!fn) return {}
    try {
        return fn(payload && typeof payload === 'object' ? payload : {})
    }
    catch {
        return {}
    }
}


function normIp(a) {
    const s = typeof a === 'string' ? a : ''
    const m = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(s)
    return (m ? m[1] : s).slice(0, 64)
}

// 未註冊路徑是使用者可控字串：去除查詢字串與片段、截斷，且過長的片段（可能是被誤放進路徑的 token 或其他機敏值）與含 @ 之片段（可能為帳密，如 //使用者:密碼@主機/）遮蔽。
// 請求目標無法解析時，hapi 以其原文為 path，可能為帶帳密、查詢字串之網址：不以 / 開頭者一律只記 <invalid>，
// 例外為 *（OPTIONS *）與空字串（請求目標不含路徑），兩者原樣記
function maskPath(p) {
    const s = String(p)
    if (s === '' || s === '*') return s
    if (!s.startsWith('/')) return '<invalid>'
    const [s1] = s.split(/[?#]/, 1)
    const s2 = s1.split('/').map((seg) => (seg.includes('@') ? '<masked>' : seg)).join('/') // 先於截長，截斷處落在帳密中間時才不會留下半段
    return s2.slice(0, MAX_PATH).split('/').map((seg) => (seg.length > MAX_SEGMENT ? '<long>' : seg)).join('/')
}

// Origin 只記 scheme://host[:port]（去除帳密、路徑、查詢字串）；無法解析者記 <invalid>
function cleanOrigin(v) {
    const s = String(v).slice(0, 400)
    if (s === 'null') return 'null'
    try {
        const u = new URL(s)
        return u.origin === 'null' ? '<invalid>' : u.origin.slice(0, MAX_HEADER)
    }
    catch {
        return '<invalid>'
    }
}

// Host 只記語法合法之 host[:port]；其餘記 <invalid>
function cleanHost(v) {
    const s = String(v).trim().slice(0, 300)
    return /^(\[[0-9a-fA-F:.]+\]|[A-Za-z0-9._-]+)(:\d{1,5})?$/.test(s) ? s.slice(0, MAX_HEADER) : '<invalid>'
}

// 被關卡拒絕之種類：一律記錄（任何端點，含未註冊路徑與公開路由）
const DENIED_KINDS = new Set(['unauthorized', 'forbidden', 'badHost', 'badOrigin', 'undeclared'])

/**
 * 由 Hapi request（於 response 事件時）與關卡之結果組出一筆紀錄；不該記的請求回傳 null
 *
 * 記：被關卡拒絕者（任何端點，含未註冊路徑與 /health；含請求目標不含路徑或無法解析者）；已註冊且非公開之路由（成功、驗證失敗、操作失敗皆記）
 * 不記：公開路由之其他結果（/health）、未註冊路徑之 404、預檢成功
 *
 * @param {Object} request Hapi request
 * @param {Object} result 關卡之結果（`gate.resultOf(request)`：gate、kind、status）
 * @returns {Object|null}
 */
export function buildAuditEntry(request, result) {
    const { gate, kind, status } = result
    // badRequest 而沒有對應之路由：請求目標不含路徑、無法解析，或路徑參數無法解碼，於對到路由之前即被拒
    const denied = DENIED_KINDS.has(kind) || (kind === 'badRequest' && gate === null)
    const { app, headers, info, route } = request
    const registered = route.path !== '/{p*}'
    if (!denied && (!registered || gate === 'public')) return null

    const received = Number(info.received) || Date.now()
    const responded = Number(info.responded) || Date.now()

    const e = {
        ts: new Date(received).toISOString(),
        method: request.method.toUpperCase(),
        // 已註冊路由記路由樣板（不可能含機敏值）；未註冊路徑記遮蔽後之原值
        path: registered ? route.path.slice(0, MAX_PATH) : maskPath(request.path),
        ip: normIp(app.auditIp || info.remoteAddress), // 請求一開始取下之位址優先（客戶端中途斷線後 socket 位址即不可得）
        status, // 499 為沒有送出回覆
        ms: Math.max(0, responded - received),
        ...getOutcome(kind, status, gate, app.opResult),
    }
    if (denied) {
        e.denied = e.code
        if (kind === 'badOrigin' && headers.origin !== undefined) e.origin = cleanOrigin(headers.origin)
        if (kind === 'badHost' && headers.host !== undefined) e.host = cleanHost(headers.host)
    }
    else if (app.auditParams) {
        e.params = app.auditParams
    }
    return e
}

// 成敗與代碼：關卡記到之失敗為準；沒有失敗，或請求端已離開（aborted，操作可能照常做完）者，看操作自己之結果（路由包裝所留之 opResult）
function getOutcome(kind, status, gate, opResult) {
    if (kind !== '' && kind !== 'aborted') return { ok: false, code: failCode(kind, gate?.can) }
    if (opResult) return opResult
    return kind === '' ? { ok: status < 400 } : { ok: false, code: failCode(kind) }
}


/**
 * 建立紀錄寫入器：同步 append（一筆一行，不交錯）、超過 maxBytes 即輪替（保留 keep 份舊檔）；
 * 任何寫檔失敗都不丟例外（不得使請求失敗），連續失敗只警告一次，恢復成功後再失敗才再警告
 *
 * - 檔案於首次寫入才建立（目錄 0700、檔案 0600，POSIX；既有之目前檔與各輪替檔若權限寬於 0600 會於首次寫入後收緊，既有目錄不改）
 * - 每次寫入前重新取得實際檔案大小（不快取）：部分寫入、外部截斷、同檔多寫入者都不會讓上限失準
 * - 輪替：目前檔→暫存名、`file.keep`→暫存名、`file.(keep-1)`→`file.keep`…、目前檔之暫存名→`file.1`，全部成功後才刪除最舊一份；
 *   任一步失敗即依相反次序全部改回原名，丟棄新紀錄（檔案維持有界）。連改回也失敗者，下一次寫入時先改回再繼續。
 *   `keep=0` 則超過上限即清掉重寫
 * - 首次寫入後刪除超過 keep 份之舊輪替檔（調降保留份數後會收斂）：先寫紀錄再刪，刪不掉者不影響紀錄，只警告一次（同一原因不重複），
 *   每次輪替後再試（輪替後緊接之寫入失敗者，於下一筆寫入成功後再試），全部刪完即不再檢查
 * - 單筆即超過上限者仍完整寫入（不拆行、不丟棄）。調降 maxBytes 後，既有的較大舊檔不會被截斷，隨輪替自然汰換
 * - append 失敗（可能留下半行）後，下一筆前置換行，使該筆仍可獨立解析
 * - `redact`：目前的 token 等機密全文；寫入前會自序列化後的整行清除（含 JSON 跳脫形式），不論它經由哪個載體進到紀錄項
 * 一個紀錄檔請只給一個實例寫入（預設檔名含 port 與非預設位址）。
 *
 * @param {Object} cfg
 * @param {String} cfg.file 紀錄檔絕對路徑
 * @param {Integer} [cfg.maxBytes] 單檔上限（位元組）
 * @param {Integer} [cfg.keep] 輪替保留份數
 * @param {Array<String>} [cfg.redact] 須自紀錄中清除之機密全文
 * @param {Object} [deps={}]
 * @param {Object} [deps.fsApi=fs] 檔案系統實作（測試注入故障用）
 * @param {Function} [deps.warn] 警告輸出，預設 console.warn
 * @param {String} [deps.platform=process.platform] 平台（決定是否收緊既有檔案權限）
 * @returns {{file: String, write: Function, record: Function, recordPlugin: Function}}
 */
export function createAuditLogger(cfg, deps = {}) {
    const fsApi = deps.fsApi || fs
    const warn = deps.warn || ((m) => console.warn(m))
    const platform = deps.platform || process.platform
    const file = cfg.file
    const maxBytes = cfg.maxBytes === undefined ? DEFAULT_AUDIT_MAX_BYTES : cfg.maxBytes
    const keep = cfg.keep === undefined ? DEFAULT_AUDIT_KEEP : cfg.keep
    // 輪替期間之暫時名稱：目前檔、最舊一份
    const tmpFile = `${file}.rotating`
    const oldFile = `${file}.dropping`
    // 須自紀錄清除之機密：長度不足 8 者不處理（避免誤傷一般字樣）；以 { value, label } 登錄，使清除後之字樣維持 <redacted>
    const secrets = []
    for (const s of Array.isArray(cfg.redact) ? cfg.redact : []) {
        if (typeof s !== 'string' || s.length < MIN_SECRET_LENGTH) continue
        secrets.push({ value: s, label: REDACTED })
    }
    let failing = false
    let dirty = false // 前一次 append 失敗（可能留下半行）
    let pruned = false // 超出保留份數之舊檔是否已全部刪除
    let pruneDue = true // 是否該清理：首次寫入，以及每次輪替成功之後；寫入成功後才清理，寫入失敗者留到下一筆
    let pruneWarned = '' // 刪不掉舊檔時最近一次之警告
    let modeChecked = false

    const fail = (err) => {
        if (failing) return
        failing = true
        try {
            warn(`[audit] cannot write audit log "${file}": ${errTextMasked(err)} (control actions keep working; this warning is not repeated until a write succeeds)`)
        }
        catch {}
    }

    // 機密清除（wsemi maskDiagText）：只遮已登錄之機密（credPatterns:false，不套用憑證樣式而改寫紀錄之一般文字），
    // 涵蓋原文、JSON 跳脫形（含 JSON 字串內再嵌 JSON 之兩層）、百分比編碼十六進位大小寫不分；未登錄任何機密時原樣
    // 前提：maskDiagText 對超過 20000 字元之輸入會截斷（接 …(len=N)），而一筆紀錄之各欄皆有上限（最壞約數千字元，見 unit-audit 之長度前提案）
    const scrub = (line) => (secrets.length > 0 ? maskDiagText(line, secrets, { credPatterns: false }) : line)

    // 本次輪替已完成之改名 [原名, 新名]；輪替完成即清空，改不回者留到下一次寫入再試
    let moves = []
    const move = (from, to) => {
        fsApi.renameSync(from, to)
        moves.push([from, to])
    }

    // 依相反次序改回原名；原名已由他人重新建立，或檔案已不在者略過
    const undo = () => {
        while (moves.length > 0) {
            const [from, to] = moves[moves.length - 1]
            if (fsApi.existsSync(to) && !fsApi.existsSync(from)) fsApi.renameSync(to, from)
            moves.pop()
        }
    }

    // 要嘛全部完成，要嘛檔案與名稱全部回到輪替之前：先只改名，全部成功後才刪除最舊一份
    const rotate = () => {
        // 上次行程於輪替中途結束所殘留者
        fsApi.rmSync(tmpFile, { force: true })
        fsApi.rmSync(oldFile, { force: true })
        try {
            move(file, tmpFile) // 最先動目前檔：此步失敗（最常見：檔案被其他程式占用）時，其他輪替檔都還沒動
            for (let i = keep; i >= 1; i--) {
                if (fsApi.existsSync(`${file}.${i}`)) move(`${file}.${i}`, i === keep ? oldFile : `${file}.${i + 1}`)
            }
            if (keep > 0) move(tmpFile, `${file}.1`)
            fsApi.rmSync(keep > 0 ? oldFile : tmpFile, { force: true })
            moves = []
        }
        catch (err) {
            try {
                undo()
            }
            catch {}
            throw err
        }
    }

    // 調降保留份數後，超出 keep 的舊輪替檔一併刪除；單一檔刪不掉時其餘照刪，不拋錯
    const prune = () => {
        const errs = []
        for (let i = keep + 1; i <= keep + 100; i++) {
            try {
                fsApi.rmSync(`${file}.${i}`, { force: true })
            }
            catch (err) {
                errs.push(err)
            }
        }
        pruneDue = false
        pruned = errs.length === 0
        if (pruned) return
        const msg = `[audit] cannot remove old audit logs of "${file}": ${errTextMasked(errs[0])} (records are still written; removal is retried at the next rotation)`
        if (msg === pruneWarned) return
        pruneWarned = msg
        try {
            warn(msg)
        }
        catch {}
    }

    const append = (line) => {
        try {
            fsApi.appendFileSync(file, line, { mode: 0o600 })
        }
        catch (err) {
            if (!err || err.code !== 'ENOENT') throw err
            fsApi.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 }) // 首次寫入或目錄被刪：建立後重試一次
            fsApi.appendFileSync(file, line, { mode: 0o600 })
        }
    }

    // mode 參數只對「新建」的檔案生效；既有之目前檔與各輪替檔若寬於 0600 則收緊（POSIX，盡力而為）
    const tightenMode = () => {
        if (modeChecked || platform === 'win32') return
        modeChecked = true
        for (let i = 0; i <= keep; i++) {
            const f = i === 0 ? file : `${file}.${i}`
            try {
                if (fsApi.statSync(f).mode & 0o077) fsApi.chmodSync(f, 0o600)
            }
            catch {}
        }
    }

    const write = (entry) => {
        let line
        try {
            line = scrub(JSON.stringify(entry)) + '\n'
        }
        catch (err) {
            fail(err)
            return
        }
        if (dirty) line = '\n' + line
        const bytes = Buffer.byteLength(line, 'utf8')
        let appending = false
        try {
            undo() // 前一次輪替失敗而尚未改回者；仍改不回則丟棄此筆，不另開新檔
            let size = 0
            try {
                size = fsApi.statSync(file).size
            }
            catch {}
            if (size > 0 && size + bytes > maxBytes) {
                rotate() // 失敗則丟棄此筆（檔案維持有界）
                pruneDue = true
            }
            appending = true
            append(line)
            dirty = false
            failing = false
            tightenMode()
            if (!pruned && pruneDue) prune()
        }
        catch (err) {
            if (appending) dirty = true
            fail(err)
        }
    }

    const record = (request, result) => {
        try {
            const e = buildAuditEntry(request, result)
            if (e) write(e)
        }
        catch (err) {
            fail(err)
        }
    }

    // 外掛驅動之事件（不經 HTTP 路由，故不在 record 內）
    const recordPlugin = (event, o) => {
        const e = buildPluginEntry(event, o)
        if (e) write(e)
    }

    return { file, write, record, recordPlugin }
}
