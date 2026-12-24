import crypto from 'crypto'
import fs from 'fs'
import os from 'os'
import path from 'path'
import trim from 'wsemi/src/trim.mjs'
import genErr from 'wsemi/src/genErr.mjs'
import isestr from 'wsemi/src/isestr.mjs'
import chkPath from 'wsemi/src/chkPath.mjs'
import chkValue from 'wsemi/src/chkValue.mjs'
import { DEFAULT_AUDIT_MAX_BYTES, DEFAULT_AUDIT_KEEP } from './auditLog.mjs'


// 預設安全：本模組集中處理「綁定位址、token、Host／Origin 檢查、高權限端點開關、操作紀錄設定」。
// 新增路由時：預設即須 token（無需任何標記）；只有 options.app.public === true 之路由免 token；
// 高權限路由以 options.app.feature 標示所屬開關（'evaluate'＝任意 JS；'system'＝系統級滑鼠鍵盤與桌面截圖）。

export const DEFAULT_HOST = '127.0.0.1'
export const DEFAULT_PORT = 7000
export const DEFAULT_USER_DATA = './user_data'

// 設定來源之環境變數名稱
export const ENV_NAMES = {
    host: 'SCREENCTL_HOST',
    token: 'SCREENCTL_TOKEN',
    tokenFile: 'SCREENCTL_TOKEN_FILE',
    enableEvaluate: 'SCREENCTL_ENABLE_EVALUATE',
    enableSystem: 'SCREENCTL_ENABLE_SYSTEM',
    allowedOrigins: 'SCREENCTL_ALLOWED_ORIGINS',
    allowedHosts: 'SCREENCTL_ALLOWED_HOSTS',
    auditLog: 'SCREENCTL_AUDIT_LOG',
    auditLogFile: 'SCREENCTL_AUDIT_LOG_FILE',
    auditLogMaxBytes: 'SCREENCTL_AUDIT_LOG_MAX_BYTES',
    auditLogKeep: 'SCREENCTL_AUDIT_LOG_KEEP',
}

const AUDIT_MAX_BYTES_RANGE = [1024, 1073741824] // 1 KiB ~ 1 GiB
const AUDIT_KEEP_RANGE = [0, 100]

// token：可印字元（0x21~0x7e，不含空白），16~256 字元
const TOKEN_RE = /^[\x21-\x7e]{16,256}$/
const BEARER_RE = /^Bearer[ \t]+([\x21-\x7e]+)$/i
const ORIGIN_RE = /^https?:\/\/(\[[0-9a-f:.]+\]|[a-z0-9._-]+)(:\d{1,5})?$/
const HOST_HEADER_RE = /^(\[[0-9a-f:.]+\]|[a-z0-9._-]+)(?::(\d{1,5}))?$/i
const IPV4_RE = /^(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/


// 設定錯誤（拒絕啟動）：code 固定為 SCREENCTL_CONFIG，訊息由呼叫端給（一律非空）
function configError(msg) {
    return genErr('SCREENCTL_CONFIG', msg)
}

function sha256(s) {
    return crypto.createHash('sha256').update(s).digest()
}

// HTTP 標頭值外圍空白只認 SP／HTAB（RFC 7230 OWS）；String.prototype.trim 連 NBSP 等 Unicode 空白都會剪掉，不可用於標頭
function ows(s) {
    return s.replace(/^[ \t]+|[ \t]+$/g, '')
}

// 清單設定（allowedOrigins、allowedHosts）：陣列或逗號分隔字串；元素型別錯誤即拒絕，不默默丟棄
function toList(v, name) {
    if (v === undefined || v === null) return []
    if (Array.isArray(v)) {
        for (const x of v) {
            if (typeof x !== 'string') throw configError(`refusing to start: ${name} entries must be strings`)
        }
        return v.map((x) => x.trim()).filter((x) => x !== '')
    }
    if (typeof v !== 'string') throw configError(`refusing to start: ${name} must be an array of strings or a comma separated string`)
    return v.split(',').map((x) => x.trim()).filter((x) => x !== '')
}

// 設定值之 origin 正規化：驗證形狀後交給 WHATWG URL 序列化，與瀏覽器送出之 Origin 同一表示法
// （小寫、去預設 port、去前導零、IPv4 簡寫展開；超界 port、無效 IPv6 會丟錯）；只容許一個尾斜線（常見貼法）
function normalizeOrigin(x, name) {
    const bad = () => configError(`refusing to start: ${name} entry "${x}" is not a valid origin (expected scheme://host[:port]; "*" and "null" are not allowed)`)
    const n = x.toLowerCase().replace(/\/$/, '')
    if (!ORIGIN_RE.test(n)) throw bad()
    let u
    try {
        u = new URL(n)
    }
    catch {
        throw bad()
    }
    if (u.origin === 'null') throw bad()
    return u.origin
}

// 設定值之 Host 名稱正規化：形狀（主機名稱或 [IPv6]，可帶 port）+ URL 驗證（無效 IPv6、超界 port 會丟錯），回傳小寫主機名稱（IPv6 保留中括號）
function normalizeHostName(x, name) {
    const bad = () => configError(`refusing to start: ${name} entry "${x}" is not a valid host name`)
    if (!HOST_HEADER_RE.test(x)) throw bad()
    let u
    try {
        u = new URL(`http://${x}`)
    }
    catch {
        throw bad()
    }
    return u.hostname
}

// 「未給」：undefined、null、空白字串。未給的選項會往環境變數／預設找（與 host、token 等其他選項一致）
const isUnset = (v) => v === undefined || v === null || (typeof v === 'string' && v.trim() === '')

// 開關：布林、數字 0／1，或 1/true/yes/on、0/false/no/off 字串；未給回傳 dflt；其他型別與不認得之值一律拒絕啟動（不默默當成預設）
function parseSwitch(v, name, dflt = false) {
    if (isUnset(v)) return dflt
    if (typeof v === 'boolean') return v
    if (v === 1) return true
    if (v === 0) return false
    const s = typeof v === 'string' ? v.trim().toLowerCase() : ''
    if (['1', 'true', 'yes', 'on'].includes(s)) return true
    if (['0', 'false', 'no', 'off'].includes(s)) return false
    throw configError(`refusing to start: ${name} must be a boolean or one of 1/true/yes/on or 0/false/no/off`)
}

// 開關之來源：選項（已給者）優先，否則環境變數，皆未給則 dflt
function pickSwitch(optVal, envVal, optName, envName, dflt) {
    if (!isUnset(optVal)) return parseSwitch(optVal, optName, dflt)
    return parseSwitch(envVal, envName, dflt)
}

// 整數設定（含端點之範圍）：經 wsemi chkValue（種類 N2、整數）——數字或數字字串（可帶前後空白）；範圍外、小數、布林、物件等其他型別皆拒絕啟動；未給回傳 dflt
// 拒啟訊息為 `refusing to start: invalid <name>: must be an integer from <min> to <max>`（chkValue 之固定格式，不含輸入值）
function parseIntInRange(v, name, [min, max], dflt) {
    if (isUnset(v)) return dflt
    const r = chkValue(v, 'N2', name, { int: true, min, max })
    if (!r.ok) throw configError(`refusing to start: ${r.msg}`)
    return r.v
}

/**
 * 解析監聽埠：環境變數 PORT > 選項 port > 7000
 *
 * 「未給」（undefined、null、空白字串）才往下一個來源找；「給了而無效」一律拒絕啟動（丟出 code 為 SCREENCTL_CONFIG 之 Error），不再靜默改用 7000
 * （使用者以為服務在 8080、實際卻在 7000，或與他人之服務撞埠）。環境變數已給（有效）時，被覆蓋之選項不檢查（維持既有之優先序語意）。
 *
 * 檢測採 wsemi chkValue 之用途 'port'（1~65535 之整數，數字或十進位數字字串，可帶前後空白），不採 'listenPort'：
 * 'listenPort' 另收 0（由作業系統配發埠），但本套件之預設 token 檔與操作紀錄檔檔名含埠號（`token-<port>`、`audit-<port>.jsonl`），埠號須於啟動前確定。
 *
 * @param {*} optPort 選項 port
 * @param {*} envPort 環境變數 PORT
 * @returns {Integer} 1~65535
 */
export function resolvePort(optPort, envPort) {
    const pick = (v, name) => {
        const r = chkValue(v, 'N2', name, { int: true, use: 'port' })
        if (!r.ok) throw configError(`refusing to start: ${r.msg}`)
        return r.v
    }
    if (!isUnset(envPort)) return pick(envPort, 'PORT')
    if (!isUnset(optPort)) return pick(optPort, 'port')
    return DEFAULT_PORT
}

/**
 * 解析 Chrome user data 資料夾：環境變數 CHROME_USER_DATA > 選項 fdUserData > `./user_data`
 *
 * 此夾由 Chrome 寫入，屬寫入目標：選項「給了而無效」（非字串、空字串、純空白、含 NUL 字元）一律拒絕啟動（丟出 code 為 SCREENCTL_CONFIG 之 Error），
 * 不靜默改用預設（使用者以為指定了位置，登入狀態卻寫到別處）。選項只有 undefined、null 視為未給，故空白字串與 port 等其他選項不同，為無效。
 * 環境變數為空字串或純空白者視為未給；已給時，被覆蓋之選項不檢查（與 resolvePort 同一語意）。
 * 有效值原字串回傳（不解析、不正規化；可帶尾端分隔字元），不檢查資料夾存在與否。
 *
 * @param {*} optUserData 選項 fdUserData
 * @param {String} [envUserData] 環境變數 CHROME_USER_DATA
 * @returns {String} 資料夾路徑
 */
export function resolveUserData(optUserData, envUserData) {
    if (!isUnset(envUserData)) return envUserData
    if (optUserData === undefined || optUserData === null) return DEFAULT_USER_DATA
    const msg = chkPath(optUserData, 'fdUserData', { nonBlank: true })
    if (msg !== '') throw configError(`refusing to start: ${msg}`)
    return optUserData
}


/**
 * 判斷監聽位址是否為迴路位址（僅本機可連入）
 *
 * 保守判定：認不得之寫法一律視為非迴路（須 token 才能啟動）
 *
 * @param {String} host 監聽位址
 * @returns {Boolean}
 */
export function isLoopbackHost(host) {
    if (typeof host !== 'string') return false
    let h = host.trim().toLowerCase()
    if (h.startsWith('[') && h.endsWith(']')) h = h.slice(1, -1)
    if (h === 'localhost') return true
    if (IPV4_RE.test(h)) return h.startsWith('127.')
    if (h === '::1' || h === '0:0:0:0:0:0:0:1') return true
    const m = /^::ffff:(.+)$/.exec(h) // IPv4-mapped IPv6
    return !!(m && IPV4_RE.test(m[1]) && m[1].startsWith('127.'))
}

/**
 * 解析 Host 標頭，回傳小寫之主機名稱（IPv6 保留中括號），格式不合回傳 null
 *
 * @param {String} v Host 標頭值
 * @returns {String|null}
 */
export function parseHostHeader(v) {
    if (typeof v !== 'string') return null
    const m = HOST_HEADER_RE.exec(ows(v))
    return m ? m[1].toLowerCase() : null
}

/**
 * 預設之 token 檔位置：預設位址為 `<使用者家目錄>/.w-screenctl/token-<port>`，
 * 其他位址為 `token-<位址>-<port>`（位址中非英數與 `.-` 者換成 `_`），避免同 port 不同位址之實例共用同一檔而互相覆寫
 *
 * @param {Integer} port 服務 port
 * @param {String} [host='127.0.0.1'] 監聽位址
 * @param {Function} [homedir=os.homedir] 取得家目錄之函式
 * @returns {String}
 */
export function defaultTokenFile(port, host = DEFAULT_HOST, homedir = os.homedir) {
    return path.join(homedir(), '.w-screenctl', `token-${hostTag(host)}${port}`)
}

// 預設位址不加標記；其他位址加「位址-」（非英數與 .- 者換成 _），讓同 port 不同位址之實例不共用同一檔
function hostTag(host) {
    const h = String(host).toLowerCase()
    return h === DEFAULT_HOST ? '' : `${h.replace(/[^a-z0-9.-]/g, '_')}-`
}

/**
 * 預設之操作紀錄檔位置：與 token 檔同目錄，`<使用者家目錄>/.w-screenctl/audit-<port>.jsonl`（非預設位址為 `audit-<位址>-<port>.jsonl`）
 *
 * @param {Integer} port 服務 port
 * @param {String} [host='127.0.0.1'] 監聽位址
 * @param {Function} [homedir=os.homedir] 取得家目錄之函式
 * @returns {String}
 */
export function defaultAuditFile(port, host = DEFAULT_HOST, homedir = os.homedir) {
    return path.join(homedir(), '.w-screenctl', `audit-${hostTag(host)}${port}.jsonl`)
}

/**
 * 寫出 token 檔：目錄 0700、檔案 0600（POSIX）；一律先寫同目錄暫存檔（獨佔建立）再一次到位，不會留下半寫入之檔，失敗時暫存檔會清除
 * - replace=true（預設；伺服器自有之預設路徑）：rename 原子取代，失敗時舊檔原封不動
 * - replace=false（使用者明指之 tokenFile）：原子建立，目標已存在（例如另一實例搶先寫入）即丟 EEXIST，絕不覆寫
 * Windows 之 mode 位元無作用，權限取決於所在資料夾之 ACL（使用者家目錄預設僅本人／系統管理者可讀）
 *
 * @param {String} file token 檔路徑
 * @param {String} token token 全文
 * @param {Object} [opt={}]
 * @param {Boolean} [opt.replace=true] 目標已存在時是否取代
 * @param {Object} [opt.fsApi=fs] 檔案系統實作（測試注入故障用）
 */
export function persistToken(file, token, { replace = true, fsApi = fs } = {}) {
    const dir = path.dirname(file)
    fsApi.mkdirSync(dir, { recursive: true, mode: 0o700 })
    const tmp = path.join(dir, `.${path.basename(file)}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`)
    const data = token + '\n'
    const rmTmp = () => {
        try {
            fsApi.rmSync(tmp, { force: true })
        }
        catch {}
    }
    try {
        fsApi.writeFileSync(tmp, data, { mode: 0o600, flag: 'wx' })
        if (replace) {
            fsApi.renameSync(tmp, file)
            return
        }
        try {
            fsApi.linkSync(tmp, file) // 原子建立；目標已存在則 EEXIST
        }
        catch (err) {
            if (err.code === 'EEXIST') throw err
            // 檔案系統不支援硬連結：退回獨佔寫入（同樣不覆寫既有檔；若是本次寫到一半失敗，清掉自己建出之半檔）
            try {
                fsApi.writeFileSync(file, data, { mode: 0o600, flag: 'wx' })
            }
            catch (err2) {
                if (err2.code !== 'EEXIST') {
                    try {
                        fsApi.rmSync(file, { force: true })
                    }
                    catch {}
                }
                throw err2
            }
        }
        rmTmp()
    }
    catch (err) {
        rmTmp()
        throw err
    }
}


/**
 * 解析並驗證安全設定；設定有誤或不安全時丟出 code='SCREENCTL_CONFIG' 之 Error（拒絕啟動）
 *
 * 優先序（新增之安全選項）：選項 > 環境變數 > 預設
 * 副作用：只讀取 token 檔，不寫檔（寫檔由呼叫端於 server 啟動成功後以 persistToken 執行）
 *
 * @param {Object} [opt={}] 同 WScreenctl 之 opt
 * @param {Object} [env=process.env] 環境變數
 * @param {Object} [ctx={}] 內部用
 * @param {Integer} [ctx.port] 服務 port（決定預設 token 檔名）
 * @returns {Object} 設定：host, loopback, token, tokenSource, tokenFile, persist, persistReplace, evaluate, enableSystem, audit({enabled,file,maxBytes,keep}), allowedOrigins, allowedHosts, hostSet, cors
 */
export function resolveSecurity(opt = {}, env = process.env, ctx = {}) {
    const o = opt && typeof opt === 'object' ? opt : {}
    const e = env || {}

    // 設定值之取字串一律經 wsemi trim：只接受字串並去除前後空白；其餘型別（false、null、數字…）回空字串，視為「未給」
    // 綁定位址
    let host = trim(o.host) || trim(e[ENV_NAMES.host]) || DEFAULT_HOST
    if (host.startsWith('[') && host.endsWith(']')) host = host.slice(1, -1)
    const loopback = isLoopbackHost(host)

    // token：選項 > 環境變數 > 檔案 > （僅迴路）自動產生
    let token = ''
    let tokenSource = ''
    let tokenFile = null
    let persist = false
    let persistReplace = true // 預設路徑（伺服器自有）可取代舊檔；使用者明指之 tokenFile 只可新建，不覆寫
    if (trim(o.token)) {
        token = trim(o.token)
        tokenSource = 'option token'
    }
    else if (trim(e[ENV_NAMES.token])) {
        token = trim(e[ENV_NAMES.token])
        tokenSource = `env ${ENV_NAMES.token}`
    }
    else {
        const fileRaw = trim(o.tokenFile) || trim(e[ENV_NAMES.tokenFile])
        const fileGiven = fileRaw ? path.resolve(fileRaw) : '' // 一律轉絕對路徑，啟動輸出才指得到實際檔案
        if (fileGiven && fs.existsSync(fileGiven)) {
            try {
                token = fs.readFileSync(fileGiven, 'utf8')
                if (token.charCodeAt(0) === 0xFEFF) token = token.slice(1) // 去除 UTF-8 BOM（PowerShell 的 > 與 Out-File 會寫入）
                token = token.trim()
            }
            catch (err) {
                throw configError(`refusing to start: cannot read token file "${fileGiven}": ${err.message}`)
            }
            tokenSource = `file ${fileGiven}`
            tokenFile = fileGiven
            if (!token) throw configError(`refusing to start: token file "${fileGiven}" is empty`)
        }
        else if (!loopback) {
            throw configError(
                `refusing to start: host "${host}" is not a loopback address and no token was provided.\n` +
                'Anyone who can reach this port could control this machine\'s mouse, keyboard and Chrome.\n' +
                `Provide a token (option "token", env ${ENV_NAMES.token}, or an existing token file via option "tokenFile" / env ${ENV_NAMES.tokenFile}), or bind to ${DEFAULT_HOST}.`,
            )
        }
        else {
            token = crypto.randomBytes(32).toString('base64url')
            tokenFile = fileGiven || defaultTokenFile(ctx.port, host)
            tokenSource = 'generated'
            persist = true
            persistReplace = !fileGiven
        }
    }
    if (!TOKEN_RE.test(token)) {
        throw configError(`refusing to start: token (${tokenSource}) must be 16-256 printable ASCII characters without whitespace (token files must be saved as UTF-8 or ASCII)`)
    }

    // 高權限端點：evaluate（任意 JS）預設關閉；系統級（滑鼠鍵盤與桌面截圖）預設開啟、可關閉（供只需操控 Chrome 之情境）
    const evaluate = pickSwitch(o.enableEvaluate, e[ENV_NAMES.enableEvaluate], 'enableEvaluate', ENV_NAMES.enableEvaluate, false)
    const enableSystem = pickSwitch(o.enableSystem, e[ENV_NAMES.enableSystem], 'enableSystem', ENV_NAMES.enableSystem, true)

    // 操作紀錄：預設開啟，預設檔與 token 檔同目錄；上限與輪替份數可調
    const auditEnabled = pickSwitch(o.auditLog, e[ENV_NAMES.auditLog], 'auditLog', ENV_NAMES.auditLog, true)
    if (!isUnset(o.auditLogFile) && typeof o.auditLogFile !== 'string') {
        throw configError('refusing to start: auditLogFile must be a string path') // 非字串不默默當成未給而改用預設位置
    }
    const auditFileRaw = trim(o.auditLogFile) || trim(e[ENV_NAMES.auditLogFile])
    const audit = {
        enabled: auditEnabled,
        file: auditFileRaw ? path.resolve(auditFileRaw) : defaultAuditFile(ctx.port, host),
        maxBytes: parseIntInRange(isUnset(o.auditLogMaxBytes) ? e[ENV_NAMES.auditLogMaxBytes] : o.auditLogMaxBytes, 'auditLogMaxBytes', AUDIT_MAX_BYTES_RANGE, DEFAULT_AUDIT_MAX_BYTES),
        keep: parseIntInRange(isUnset(o.auditLogKeep) ? e[ENV_NAMES.auditLogKeep] : o.auditLogKeep, 'auditLogKeep', AUDIT_KEEP_RANGE, DEFAULT_AUDIT_KEEP),
    }

    // 跨站白名單：預設空（全拒）；不接受 * 與 null
    const rawOrigins = o.allowedOrigins !== undefined && o.allowedOrigins !== null ? o.allowedOrigins : e[ENV_NAMES.allowedOrigins]
    const allowedOrigins = []
    for (const x of toList(rawOrigins, 'allowedOrigins')) {
        const n = normalizeOrigin(x, 'allowedOrigins')
        if (!allowedOrigins.includes(n)) allowedOrigins.push(n)
    }

    // Host 標頭白名單：綁迴路時內建本機名稱；另可追加（例：反向代理之對外名稱）
    const rawHosts = o.allowedHosts !== undefined && o.allowedHosts !== null ? o.allowedHosts : e[ENV_NAMES.allowedHosts]
    const allowedHosts = []
    for (const x of toList(rawHosts, 'allowedHosts')) {
        const n = normalizeHostName(x, 'allowedHosts')
        if (!allowedHosts.includes(n)) allowedHosts.push(n)
    }
    const hostSet = new Set(allowedHosts)
    if (loopback) {
        for (const n of ['localhost', '127.0.0.1', '[::1]']) hostSet.add(n)
        const self = host.includes(':') ? `[${host.toLowerCase()}]` : host.toLowerCase()
        hostSet.add(self)
    }

    return {
        host,
        loopback,
        token,
        tokenSource,
        tokenFile,
        persist,
        persistReplace,
        evaluate,
        enableSystem,
        audit,
        allowedOrigins,
        allowedHosts,
        hostCheck: hostSet.size > 0,
        hostSet,
        cors: allowedOrigins.length > 0 ? { origin: [...allowedOrigins], credentials: false, maxAge: 600 } : false,
    }
}


// 拒絕：回統一格式之錯誤並接管回應；同時把原因碼記在 request.app.denied，供操作紀錄使用（auditLog.buildAuditEntry）
function deny(request, h, status, code, error, headers = {}) {
    if (request && request.app && typeof request.app === 'object') request.app.denied = code
    const res = h.response({ ok: false, error, code, retry: 'never' }).code(status)
    for (const [k, v] of Object.entries(headers)) res.header(k, v)
    return res.takeover()
}

/**
 * 檢查 Authorization 標頭之 Bearer token（定時比較）
 *
 * 兩邊先各自雜湊成等長摘要再 timingSafeEqual，長度與內容皆不影響比較時間；
 * 格式不符時仍做一次比較，避免以回應時間分辨「格式錯」與「值錯」。
 *
 * @param {String} authorization Authorization 標頭值
 * @param {Buffer} expectedDigest 正確 token 之 sha256 摘要
 * @returns {Boolean}
 */
export function checkBearer(authorization, expectedDigest) {
    const m = typeof authorization === 'string' ? BEARER_RE.exec(ows(authorization)) : null
    const given = sha256(m ? m[1] : '')
    const same = crypto.timingSafeEqual(given, expectedDigest)
    return !!m && same
}

/**
 * 建立 Hapi 閘門
 *
 * onRequest（先於路由比對，涵蓋所有請求含 404 與 CORS 預檢）：
 *   - Host 標頭須在白名單（綁迴路時為本機名稱）→ 擋 DNS rebinding
 *   - 帶 Origin 之請求須在 allowedOrigins（預設空＝一律拒絕）→ 擋跨站
 *   - 請求目標不含路徑者（request.path 為空字串）→ 400 VALIDATION，不論有無 token；只看路徑是否為空，其餘請求不受影響
 * onPreAuth（路由比對後，先於 payload 解析與 Joi 驗證）：
 *   - options.app.public === true 之路由（目前僅 GET /health）免 token
 *   - 其餘一律須 Bearer token（預設拒絕，不特別放行任何 method）
 *   - options.app.feature === 'evaluate' 且 evaluate 未開啟 → 403 EVALUATE_DISABLED
 *   - options.app.feature === 'system' 且系統級關閉（enableSystem=false）→ 403 SYSTEM_DISABLED
 * onPreResponse（Hapi 21.4.13 起新增之 Host 格式驗證所需）：Hapi 在 onRequest 之前即以 400 擋下格式不合之 Host，
 *   本套件之 onRequest 執行不到；此處把「Hapi 回 400 且本套件之 Host 判定為拒絕」的請求改為本套件之 403 FORBIDDEN_HOST（契約不變）
 * 每次拒絕都把原因碼記在 request.app.denied（操作紀錄用）
 * 注意：Hapi 內建之 notFound 與 CORS 預檢（OPTIONS）特殊路由不經 onPreAuth（server.ext 於建立後才註冊，
 * 不會重建特殊路由之生命週期；api-security 之預檢測試鎖定此行為）。預檢因此不需 token，且已受 onRequest 的 Origin／Host 檢查；
 * 它只回 CORS 標頭，不執行任何 handler。
 *
 * @param {Object} cfg resolveSecurity 之回傳
 * @returns {{onRequest: Function, onPreAuth: Function, onPreResponse: Function}}
 */
export function createGate(cfg) {
    const digest = sha256(cfg.token)
    const origins = new Set(cfg.allowedOrigins)

    // 原始標頭中某名稱出現幾次：Node 對重複的 Host／Authorization 只留第一個，閘門看不到後者；
    // 重複本身即為格式異常（前面若有代理，代理與本服務可能各看到不同的值），一律拒絕
    const rawCount = (request, name) => {
        const raw = request.raw && request.raw.req && request.raw.req.rawHeaders
        if (!Array.isArray(raw)) return 0
        let n = 0
        for (let i = 0; i < raw.length; i += 2) {
            if (String(raw[i]).toLowerCase() === name) n++
        }
        return n
    }

    // Host 判定之唯一擁有者（onRequest 與 onPreResponse 共用同一判定，兩處不會各執一詞）：
    // 回傳拒絕訊息；null＝本套件放行此 Host
    const hostVerdict = (request) => {
        if (rawCount(request, 'host') > 1) return 'forbidden: duplicate Host header'
        if (cfg.hostCheck) {
            const name = parseHostHeader(request.headers.host)
            if (name === null || !cfg.hostSet.has(name)) return 'forbidden: Host header is not allowed'
        }
        return null
    }

    const onRequest = (request, h) => {
        const why = hostVerdict(request)
        if (why) return deny(request, h, 403, 'FORBIDDEN_HOST', why)
        // 請求之 Origin 與白名單逐字比對（瀏覽器送出的已是正規化小寫；白名單已於設定時正規化），檢查之值即使用之值
        const origin = request.headers.origin
        if (origin !== undefined && !origins.has(String(origin))) {
            return deny(request, h, 403, 'FORBIDDEN_ORIGIN', 'forbidden: cross-origin requests are not allowed')
        }
        // 請求目標不含路徑者回 400，不進路由比對；排在 Host、Origin 判定之後，這兩項之拒絕原因不因此改變
        if (!isestr(request.path)) {
            return deny(request, h, 400, 'VALIDATION', 'invalid request target: must include a path')
        }
        return h.continue
    }

    const onPreAuth = (request, h) => {
        const app = (request.route && request.route.settings && request.route.settings.app) || {}
        if (app.public === true) return h.continue
        if (rawCount(request, 'authorization') > 1 || !checkBearer(request.headers.authorization, digest)) {
            return deny(request, h, 401, 'UNAUTHORIZED', 'unauthorized: missing or invalid Bearer token', { 'www-authenticate': 'Bearer' })
        }
        if (app.feature === 'evaluate' && !cfg.evaluate) {
            return deny(
                request, h, 403, 'EVALUATE_DISABLED',
                `forbidden: /chrome/evaluate is disabled; enable it with option "enableEvaluate", env ${ENV_NAMES.enableEvaluate}=1 or "node g.mjs --evaluate"`,
            )
        }
        if (app.feature === 'system' && !cfg.enableSystem) {
            return deny(
                request, h, 403, 'SYSTEM_DISABLED',
                `forbidden: system-level mouse/keyboard/screenshot endpoints are disabled; enable them with option "enableSystem", env ${ENV_NAMES.enableSystem}=1 (or start without "node g.mjs --no-system")`,
            )
        }
        return h.continue
    }

    // Hapi 21.4.13 起，Host 標頭格式不合 RFC 9112 3.2 者由 Hapi 自身在請求生命週期最前（早於所有 onRequest 擴充）回 400，
    // 本套件之 onRequest 因此執行不到。此處於回應階段補上：Hapi 以 400 錯誤回應的請求，若依本套件自己之 Host 判定（hostVerdict）
    // 應拒絕，則改為本套件之 403 FORBIDDEN_HOST 並記 request.app.denied（操作紀錄照常寫一筆）。
    // 只用公開介面（request.response 之 Boom 狀態、request.headers），不讀 Hapi 私有欄位或錯誤訊息文字；
    // 本套件判定放行者（含非迴路又未設 allowedHosts 而不檢查 Host 時）維持 Hapi 原回應，不改寫
    const onPreResponse = (request, h) => {
        const res = request.response
        if (!res || !res.isBoom || !res.output || res.output.statusCode !== 400) return h.continue
        if (request.app && request.app.denied) return h.continue
        const why = hostVerdict(request)
        if (!why) return h.continue
        return deny(request, h, 403, 'FORBIDDEN_HOST', why)
    }

    return { onRequest, onPreAuth, onPreResponse }
}

/**
 * 啟動後輸出之安全摘要（不含 token 全文）
 *
 * @param {Object} cfg resolveSecurity 之回傳
 * @returns {{info: String[], warn: String[]}}
 */
export function describeSecurity(cfg) {
    const info = []
    const warn = []
    info.push(
        `[security] bind=${cfg.host} (${cfg.loopback ? 'loopback only' : 'NOT loopback'}) | auth=Bearer token (${cfg.tokenSource.startsWith('generated') ? 'generated' : cfg.tokenSource.split(' ')[0]})` +
        ` | evaluate=${cfg.evaluate ? 'ENABLED' : 'disabled'} | cors=${cfg.allowedOrigins.length ? cfg.allowedOrigins.join(',') : 'off'}`,
    )
    if (cfg.persist) {
        info.push(`[security] token file: ${cfg.tokenFile}`)
        info.push('[security] send header "Authorization: Bearer <contents of the token file>" (the token itself is not printed)')
    }
    else if (cfg.tokenFile) {
        info.push(`[security] token read from file: ${cfg.tokenFile}`)
    }
    if (!cfg.loopback) {
        warn.push(
            `[security] WARNING: listening on non-loopback address ${cfg.host}. Anyone who can reach this port and holds the token controls this machine's mouse, keyboard and Chrome. ` +
            'The token travels in clear text over HTTP: prefer an SSH tunnel or a TLS reverse proxy, and firewall the port.',
        )
        if (!cfg.allowedHosts.length) warn.push('[security] WARNING: Host header is not checked on a non-loopback bind; set allowedHosts to enable it.')
    }
    // 目前啟用之能力（系統級、evaluate、操作紀錄路徑）
    const a = cfg.audit
    info.push(
        '[security] capabilities: chrome=on' +
        ` | system(mouse/keyboard/screenshot)=${cfg.enableSystem ? 'on' : 'DISABLED'}` +
        ` | evaluate=${cfg.evaluate ? 'ON' : 'off'}` +
        ` | audit-log=${a.enabled ? `${a.file} (max ${a.maxBytes} bytes x ${a.keep} rotated)` : 'OFF'}`,
    )
    if (cfg.evaluate) {
        warn.push('[security] WARNING: /chrome/evaluate is ENABLED: callers holding the token can run arbitrary JavaScript in the controlled Chrome page.')
    }
    if (!a.enabled) {
        warn.push('[security] WARNING: audit log is OFF: control actions and rejected requests are not recorded.')
    }
    return { info, warn }
}
