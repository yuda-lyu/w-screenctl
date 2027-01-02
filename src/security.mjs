import crypto from 'crypto'
import fs from 'fs'
import os from 'os'
import path from 'path'
import trim from 'wsemi/src/trim.mjs'
import genErr from 'wsemi/src/genErr.mjs'
import chkPath from 'wsemi/src/chkPath.mjs'
import chkValue from 'wsemi/src/chkValue.mjs'
import genTmpFilePath from 'wsemi/src/genTmpFilePath.mjs'
import isPlainObj from 'wsemi/src/isPlainObj.mjs'
import { errTextMasked } from './util/errText.mjs'
import { DEFAULT_AUDIT_MAX_BYTES, DEFAULT_AUDIT_KEEP } from './auditLog.mjs'


// 預設安全：本模組集中處理「綁定位址、token、Host／Origin 白名單、高權限端點開關、操作紀錄」之設定。
// 請求之驗證由關卡負責（genGate.mjs，自有套件 w-serv-gate）。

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
    driver: 'SCREENCTL_DRIVER',
    pluginToken: 'SCREENCTL_PLUGIN_TOKEN',
    pluginTokenFile: 'SCREENCTL_PLUGIN_TOKEN_FILE',
}

const DRIVERS = ['playwright', 'plugin']

const AUDIT_MAX_BYTES_RANGE = [1024, 1073741824] // 1 KiB ~ 1 GiB
const AUDIT_KEEP_RANGE = [0, 100]

// token：可印字元（0x21~0x7e，不含空白），16~256 字元
const TOKEN_RE = /^[\x21-\x7e]{16,256}$/
const ORIGIN_RE = /^https?:\/\/(\[[0-9a-f:.]+\]|[a-z0-9._-]+)(:\d{1,5})?$/
const HOST_HEADER_RE = /^(\[[0-9a-f:.]+\]|[a-z0-9._-]+)(?::(\d{1,5}))?$/i
const IPV4_RE = /^(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/


// 設定錯誤（拒絕啟動）：code 固定為 SCREENCTL_CONFIG，訊息由呼叫端給（一律非空）
function configError(msg) {
    return genErr('SCREENCTL_CONFIG', msg)
}

/**
 * 檢查設定物件：未給（undefined、null）為全部用預設；給了而非一般物件（陣列、字串、類別實例、函數等）一律拒絕啟動，
 * 不靜默以全部預設值啟動。訊息不含所給之值
 *
 * @param {*} opt WScreenctl 之 opt
 */
export function checkOpt(opt) {
    if (opt === undefined || opt === null || isPlainObj(opt)) return
    throw configError('refusing to start: invalid opt: must be a readable object')
}

// 清單設定（allowedOrigins、allowedHosts）：陣列或逗號分隔字串；元素型別錯誤即拒絕，不默默丟棄。
// 回傳非空白之元素 { text, at }；at 為拒啟訊息所用之名稱，帶該元素於所給清單中之位置（自 0 起，空白元素亦計入）。訊息不含所給之值
function toList(v, name) {
    if (v === undefined || v === null) return []
    if (!Array.isArray(v) && typeof v !== 'string') throw configError(`refusing to start: invalid ${name}: must be an array of strings or a comma separated string`)
    return Array.from(Array.isArray(v) ? v : v.split(','), (x, i) => {
        const at = `${name}[${i}]`
        if (typeof x !== 'string') throw configError(`refusing to start: invalid ${at}: must be a string`)
        return { text: x.trim(), at }
    }).filter((x) => x.text !== '')
}

// 清單設定之取值：選項 > 環境變數。空陣列為明確指定「不追加」，不看環境變數；其餘沒有任何元素者（未給、空字串、純空白、
// 只有逗號、元素皆為空白之陣列〔命令列給空字串即此〕）視為未給，改用環境變數。拒啟訊息之名稱依實際來源（選項名或環境變數名）
function pickList(o, e, key) {
    const v = o[key]
    const r = toList(v, key)
    const isExplicit = r.length > 0 || (Array.isArray(v) && v.length === 0)
    return isExplicit ? r : toList(e[ENV_NAMES[key]], ENV_NAMES[key])
}

// 設定值之 origin 正規化：驗證形狀後交給 WHATWG URL 序列化，與瀏覽器送出之 Origin 同一表示法
// （小寫、去預設 port、去前導零、IPv4 簡寫展開；超界 port、無效 IPv6 會丟錯）；只容許一個尾斜線（常見貼法）
function normalizeOrigin({ text, at }) {
    const bad = () => configError(`refusing to start: invalid ${at}: must be an origin (scheme://host[:port]; "*" and "null" are not allowed)`)
    const n = text.toLowerCase().replace(/\/$/, '')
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
function normalizeHostName({ text, at }) {
    const bad = () => configError(`refusing to start: invalid ${at}: must be a host name (IPv6 in brackets)`)
    if (!HOST_HEADER_RE.test(text)) throw bad()
    let u
    try {
        u = new URL(`http://${text}`)
    }
    catch {
        throw bad()
    }
    return u.hostname
}

// 「未給」：undefined、null、空白字串。未給的選項會往環境變數／預設找（與 host、token 等其他選項一致）
const isUnset = (v) => v === undefined || v === null || (typeof v === 'string' && v.trim() === '')

// 寫入目標之路徑選項（fdUserData、tokenFile、auditLogFile）：undefined、null 為未給，回傳 undefined；
// 給了而無效（非字串、空字串、純空白、含 NUL 字元）一律拒絕啟動，不靜默改用預設——使用者以為指定了位置，檔案卻寫到別處。
// 訊息為 wsemi chkPath 之固定格式，不含輸入值
function pickPath(v, name) {
    if (v === undefined || v === null) return undefined
    const msg = chkPath(v, name, { nonBlank: true })
    if (msg !== '') throw configError(`refusing to start: ${msg}`)
    return v
}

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
    return pickPath(optUserData, 'fdUserData') ?? DEFAULT_USER_DATA
}


/**
 * 解析 Chrome 之驅動：選項 driver > 環境變數 SCREENCTL_DRIVER > `'playwright'`；給了而非 `'playwright'`、`'plugin'` 者拒絕啟動
 *
 * @param {*} optDriver 選項 driver
 * @param {String} [envDriver] 環境變數 SCREENCTL_DRIVER
 * @returns {String} `'playwright'`（伺服器自己啟動 Chrome）或 `'plugin'`（由使用者之瀏覽器外掛執行）
 */
export function resolveDriver(optDriver, envDriver) {
    const isOpt = !isUnset(optDriver)
    const v = isOpt ? optDriver : envDriver
    if (isUnset(v)) return DRIVERS[0]
    const r = trim(v)
    if (!DRIVERS.includes(r)) throw configError(`refusing to start: invalid ${isOpt ? 'driver' : ENV_NAMES.driver}: must be "playwright" or "plugin"`)
    return r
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

/**
 * 預設之外掛配對碼檔位置：與 token 檔同目錄，`<使用者家目錄>/.w-screenctl/plugin-token-<port>`（非預設位址為 `plugin-token-<位址>-<port>`）
 *
 * @param {Integer} port 服務 port
 * @param {String} [host='127.0.0.1'] 監聽位址
 * @param {Function} [homedir=os.homedir] 取得家目錄之函式
 * @returns {String}
 */
export function defaultPluginTokenFile(port, host = DEFAULT_HOST, homedir = os.homedir) {
    return path.join(homedir(), '.w-screenctl', `plugin-token-${hostTag(host)}${port}`)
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
    const tmp = genTmpFilePath('tmp', { fd: dir, prefix: `.${path.basename(file)}.` }) // 前綴過長者截短，故目標檔名接近一段之上限時仍可寫入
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

// 讀權杖檔：去除 BOM 與前後空白；讀不到、空檔皆拒絕啟動。what 為訊息中之名稱
function readTokenFile(file, what) {
    let v
    try {
        v = fs.readFileSync(file, 'utf8')
    }
    catch (err) {
        throw configError(`refusing to start: cannot read ${what} file "${file}": ${errTextMasked(err)}`)
    }
    if (v.charCodeAt(0) === 0xFEFF) v = v.slice(1) // 去除 UTF-8 BOM（PowerShell 的 > 與 Out-File 會寫入）
    v = v.trim()
    if (!v) throw configError(`refusing to start: ${what} file "${file}" is empty`)
    return v
}

const genToken = () => crypto.randomBytes(32).toString('base64url')

function checkToken(v, what, source) {
    if (TOKEN_RE.test(v)) return
    throw configError(`refusing to start: ${what} (${source}) must be 16-256 printable ASCII characters without whitespace (${what} files must be saved as UTF-8 or ASCII)`)
}

// 外掛之配對碼：選項 > 環境變數 > 檔案（已存在即沿用，預設位置亦同，伺服器重新啟動後使用者不必重新配對）> （僅迴路）自動產生
function resolvePluginToken(o, e, { port, host, loopback, token }) {
    let value = trim(o.pluginToken)
    let source = 'option pluginToken'
    let file = null
    let persist = false
    if (!value) {
        value = trim(e[ENV_NAMES.pluginToken])
        source = `env ${ENV_NAMES.pluginToken}`
    }
    if (!value) {
        const fileRaw = trim(pickPath(o.pluginTokenFile, 'pluginTokenFile')) || trim(e[ENV_NAMES.pluginTokenFile])
        file = fileRaw ? path.resolve(fileRaw) : defaultPluginTokenFile(port, host)
        persist = !fs.existsSync(file)
        if (persist && !loopback) {
            throw configError(
                `refusing to start: a plugin token must be provided on a non-loopback address (option "pluginToken", env ${ENV_NAMES.pluginToken}, ` +
                `or an existing file via option "pluginTokenFile" / env ${ENV_NAMES.pluginTokenFile})`,
            )
        }
        value = persist ? genToken() : readTokenFile(file, 'plugin token')
        source = persist ? 'generated' : `file ${file}`
    }
    checkToken(value, 'plugin token', source)
    if (value === token) throw configError('refusing to start: pluginToken must not be the same as token')
    return { token: value, file, persist }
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
 * @param {String} [ctx.driver] resolveDriver 之結果；`'plugin'` 以外者不讀 pluginToken、pluginTokenFile
 * @returns {Object} 設定：host, loopback, token, tokenSource, tokenFile, persist, persistReplace, evaluate, enableSystem, audit({enabled,file,maxBytes,keep}), allowedOrigins, allowedHosts, hostCheck, hostSet；外掛驅動者另有 plugin({token,file,persist})
 */
export function resolveSecurity(opt = {}, env = process.env, ctx = {}) {
    checkOpt(opt)
    const o = opt ?? {}
    const e = env || {}

    // 先於讀 token 檔；不論 auditLog 是否關閉都檢查
    const auditLogFile = trim(pickPath(o.auditLogFile, 'auditLogFile'))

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
        const fileRaw = trim(pickPath(o.tokenFile, 'tokenFile')) || trim(e[ENV_NAMES.tokenFile])
        const fileGiven = fileRaw ? path.resolve(fileRaw) : '' // 一律轉絕對路徑，啟動輸出才指得到實際檔案
        if (fileGiven && fs.existsSync(fileGiven)) {
            token = readTokenFile(fileGiven, 'token')
            tokenSource = `file ${fileGiven}`
            tokenFile = fileGiven
        }
        else if (!loopback) {
            throw configError(
                `refusing to start: invalid ${trim(o.host) ? 'host' : ENV_NAMES.host}: must be a loopback address when no token is provided.\n` + // 名稱依實際來源，不含所給之值
                'Anyone who can reach this port could control this machine\'s mouse, keyboard and Chrome.\n' +
                `Provide a token (option "token", env ${ENV_NAMES.token}, or an existing token file via option "tokenFile" / env ${ENV_NAMES.tokenFile}), or bind to ${DEFAULT_HOST}.`,
            )
        }
        else {
            token = genToken()
            tokenFile = fileGiven || defaultTokenFile(ctx.port, host)
            tokenSource = 'generated'
            persist = true
            persistReplace = !fileGiven
        }
    }
    checkToken(token, 'token', tokenSource)
    const plugin = ctx.driver === 'plugin' ? resolvePluginToken(o, e, { port: ctx.port, host, loopback, token }) : null

    // 高權限端點：evaluate（任意 JS）預設關閉；系統級（滑鼠鍵盤與桌面截圖）預設開啟、可關閉（供只需操控 Chrome 之情境）
    const evaluate = pickSwitch(o.enableEvaluate, e[ENV_NAMES.enableEvaluate], 'enableEvaluate', ENV_NAMES.enableEvaluate, false)
    const enableSystem = pickSwitch(o.enableSystem, e[ENV_NAMES.enableSystem], 'enableSystem', ENV_NAMES.enableSystem, true)

    // 操作紀錄：預設開啟，預設檔與 token 檔同目錄；上限與輪替份數可調
    const auditEnabled = pickSwitch(o.auditLog, e[ENV_NAMES.auditLog], 'auditLog', ENV_NAMES.auditLog, true)
    const auditFileRaw = auditLogFile || trim(e[ENV_NAMES.auditLogFile])
    const audit = {
        enabled: auditEnabled,
        file: auditFileRaw ? path.resolve(auditFileRaw) : defaultAuditFile(ctx.port, host),
        maxBytes: parseIntInRange(isUnset(o.auditLogMaxBytes) ? e[ENV_NAMES.auditLogMaxBytes] : o.auditLogMaxBytes, 'auditLogMaxBytes', AUDIT_MAX_BYTES_RANGE, DEFAULT_AUDIT_MAX_BYTES),
        keep: parseIntInRange(isUnset(o.auditLogKeep) ? e[ENV_NAMES.auditLogKeep] : o.auditLogKeep, 'auditLogKeep', AUDIT_KEEP_RANGE, DEFAULT_AUDIT_KEEP),
    }

    // 跨站白名單：預設空（全拒）；不接受 * 與 null
    const allowedOrigins = [...new Set(pickList(o, e, 'allowedOrigins').map((x) => normalizeOrigin(x)))]

    // Host 標頭白名單：綁迴路時內建本機名稱；另可追加（例：反向代理之對外名稱）
    const allowedHosts = [...new Set(pickList(o, e, 'allowedHosts').map((x) => normalizeHostName(x)))]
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
        ...(plugin ? { plugin } : {}),
    }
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
    if (cfg.plugin) {
        info.push('[security] chrome driver=plugin: /chrome/* works in the browser tab the user allows through the w-screenctl extension')
        if (cfg.plugin.file) info.push(`[security] plugin token file: ${cfg.plugin.file} (enter its contents in the extension as the pairing code; it is not printed)`)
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
