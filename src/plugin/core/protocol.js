// 伺服器與外掛之間之協定：全部訊息、欄位、上限與代碼只寫在此處，兩端皆依本表檢查收到之訊息（帳本 PLG-02）
//
// 每則訊息為一個 JSON 物件，`type` 為種類；種類、方向、欄位不在表上者一律不處理。
// 本檔同時由伺服器（Node）與外掛載入，不得使用只有其中一邊才有之功能。

// 協定版本：只在協定不相容時加 1，與套件版本無關
export const PROTOCOL = 1

// 連線端點之路徑，與 HTTP 同一埠
export const PATH = '/plugin'

// 時間（毫秒）與大小（位元組、字元）
export const LIMITS = Object.freeze({
    msPair: 5000, // 完成配對
    msPing: 10000, // 伺服器送 ping 之間隔；連續 missPing 次沒有回覆即視為中斷
    missPing: 2,
    msSilent: 35000, // 外掛多久沒有收到任何訊息即視為中斷
    msRetry: 5000, // 中斷後外掛重連之間隔
    msLost: 60000, // 中斷多久後結束控制
    maxUnpaired: 5, // 同時未完成配對之連線數
    bytesUnpaired: 8 * 1024, // 未完成配對者累計可送之位元組
    bytesMessage: 64 * 1024 * 1024, // 伺服器收一則訊息之上限
    bytesResult: 48 * 1024 * 1024, // 外掛送一則結果之上限，超過者改回 TOO_LARGE
    charsUrl: 65536,
    charsScript: 100000,
    charsError: 20000, // 腳本自己之錯誤文字
    events: 100, // 一則 input 指令之事件數
    msCommand: 320000, // 指令時限之上限
    coord: 50000,
    wheel: 10000,
})

// 關閉連線之代碼（WebSocket 之 4000～4999 供應用程式自訂）
export const CLOSE = Object.freeze({
    PROTOCOL: 4001, // 協定版本不符
    PAIRING: 4002, // 配對碼不符
    TIMEOUT: 4003, // 沒有在時限內完成配對
    BAD_MESSAGE: 4004, // 收到表上沒有或欄位不合之訊息
    SUPERSEDED: 4005, // 同一授權已由另一條連線續行
    STOPPING: 4006, // 伺服器停止
    DONE: 4007, // 沒有受控分頁，不再需要連線
})

// 授權結束之原因。前五項由外掛送出，後三項由伺服器送出
export const END_BY_PLUGIN = Object.freeze(['stopped', 'cancelled', 'closed', 'crashed', 'unsupported'])
export const END_BY_SERVER = Object.freeze(['replaced', 'released', 'stopping'])

// 指令失敗之代碼，由外掛送出；伺服器轉為固定文字，不採用外掛所附之文字（SCRIPT 除外：腳本自己拋出之錯誤）
export const FAILS = Object.freeze([
    'NO_GRANT', // 授權代號不符或控制已結束
    'BAD_COMMAND', // 指令之種類或欄位不合
    'BAD_URL', // 不接受之網址
    'NET', // 導頁失敗；text 為 net::ERR_ 開頭之代碼
    'UNSAVED', // 頁面有未儲存之內容，不離開
    'DIALOG', // 使用者自己之操作所引起之確認框開啟中
    'EVALUATE_OFF', // 使用者沒有勾選允許執行程式碼
    'SCRIPT', // 腳本自己之錯誤；text 為原文
    'GONE', // 執行期間頁面已換頁
    'TOO_LARGE', // 結果過大
    'TIMEOUT', // 時限到期
    'UNREACHABLE', // 該位置在無法操作之內嵌框架內
    'FAILED', // 其他
])

const RE_HEX64 = /^[0-9a-f]{64}$/
const RE_GRANT = /^[0-9a-f]{32}$/
const RE_COMMAND = /^[A-Za-z]{1,60}$/

const isInt = (min, max) => (v) => Number.isInteger(v) && v >= min && v <= max
const isNum = (max) => (v) => typeof v === 'number' && Number.isFinite(v) && Math.abs(v) <= max
const isText = (max, min = 0) => (v) => typeof v === 'string' && v.length >= min && v.length <= max
const isIn = (list) => (v) => list.includes(v)
const isBool = (v) => typeof v === 'boolean'
const isMatch = (re) => (v) => typeof v === 'string' && re.test(v)
const isObj = (v) => typeof v === 'object' && v !== null && !Array.isArray(v)
const isAny = () => true
const optional = (f) => Object.assign((v) => f(v), { isOptional: true })

// 欄位恰為表上所列者，且各欄皆合格
function isShape(o, fields) {
    if (!isObj(o)) return false
    if (!Object.keys(o).every((k) => Object.hasOwn(fields, k))) return false
    return Object.entries(fields).every(([k, f]) => (Object.hasOwn(o, k) ? f(o[k]) : f.isOptional === true))
}

const isGrant = isMatch(RE_GRANT)
const isUrl = isText(LIMITS.charsUrl)
const isCoord = isNum(LIMITS.coord)
const isWheel = isNum(LIMITS.wheel)
const isMods = isInt(0, 15) // Alt 1、Control 2、Meta 4、Shift 8

// 輸入事件：伺服器已展開，外掛照次序執行
const EVENTS = {
    mouse: {
        kind: isAny,
        type: isIn(['move', 'down', 'up']),
        x: isCoord,
        y: isCoord,
        button: isIn(['none', 'left', 'middle', 'right']),
        buttons: isInt(0, 7), // left 1、right 2、middle 4
        clickCount: isInt(0, 2),
        modifiers: isMods,
    },
    wheel: { kind: isAny, x: isCoord, y: isCoord, dx: isWheel, dy: isWheel, modifiers: isMods },
    key: {
        kind: isAny,
        type: isIn(['down', 'up']),
        key: isText(30, 1),
        code: isText(30, 1),
        keyCode: isInt(0, 255),
        location: isInt(0, 3),
        text: isText(1),
        modifiers: isMods,
        isRepeat: isBool,
        commands: (v) => Array.isArray(v) && v.length <= 2 && v.every(isMatch(RE_COMMAND)), // 只有 macOS 之編輯快捷鍵才有
    },
    text: { kind: isAny, text: isText(2, 1) }, // 一個字元，UTF-16 至多兩個單位
}

const isEvent = (e) => isObj(e) && typeof e.kind === 'string' && Object.hasOwn(EVENTS, e.kind) && isShape(e, EVENTS[e.kind])

// 指令：名稱 → args 之欄位
export const OPS = {
    url: {}, // 目前網址
    navigate: { url: isText(LIMITS.charsUrl, 1) },
    screenshot: {},
    evaluate: { script: isText(LIMITS.charsScript, 1) },
    input: { events: (v) => Array.isArray(v) && v.length >= 1 && v.length <= LIMITS.events && v.every(isEvent) },
    replace: { next: isGrant }, // 於背景另開一頁接手，next 為新授權之代號
    close: {}, // 結束控制；由伺服器開出之分頁一併關閉
}

const INFO = {
    browser: isIn(['chrome', 'edge', 'firefox', 'chromium']),
    version: isMatch(/^[\w.-]{1,40}$/),
    platform: isMatch(/^[a-z]{1,20}$/),
    input: isIn(['native', 'simulated']),
    evaluate: isBool,
}

// 訊息：種類 → { from, fields }；from 為 both 者兩端皆可送
const MESSAGES = {
    // 配對：依序各一則
    hello: { from: 'plugin', fields: { protocol: isInt(0, 1e6), nonce: isMatch(RE_HEX64) } },
    welcome: { from: 'server', fields: { protocol: isInt(0, 1e6), nonce: isMatch(RE_HEX64), mac: isMatch(RE_HEX64) } },
    prove: { from: 'plugin', fields: { mac: isMatch(RE_HEX64), info: (v) => isShape(v, INFO) } },
    ready: { from: 'server', fields: {} },
    // 保活
    ping: { from: 'server', fields: {} },
    pong: { from: 'plugin', fields: {} },
    // 授權
    grant: { from: 'plugin', fields: { url: isUrl } },
    resume: { from: 'plugin', fields: { grant: isGrant, url: isUrl } },
    granted: { from: 'server', fields: { grant: isGrant } },
    refused: { from: 'server', fields: {} },
    end: { from: 'both', fields: { grant: isGrant, reason: isIn([...END_BY_PLUGIN, ...END_BY_SERVER]) } },
    // 狀態
    url: { from: 'plugin', fields: { grant: isGrant, url: isUrl } },
    setting: { from: 'plugin', fields: { evaluate: isBool } },
    // 指令與結果
    cmd: {
        from: 'server',
        fields: {
            id: isInt(1, Number.MAX_SAFE_INTEGER),
            grant: isGrant,
            op: isIn(Object.keys(OPS)),
            args: isObj,
            ms: isInt(1, LIMITS.msCommand),
        },
    },
    result: {
        from: 'plugin',
        fields: {
            id: isInt(1, Number.MAX_SAFE_INTEGER),
            isOk: isBool,
            value: optional(isAny),
            code: optional(isIn(FAILS)),
            text: optional(isText(LIMITS.charsError)),
        },
    },
}

/**
 * 解析並檢查一則收到之訊息
 *
 * @param {*} data WebSocket 收到之內容，須為字串
 * @param {String} from 對方是哪一端：`'plugin'` 或 `'server'`
 * @returns {Object|null} 訊息；不是 JSON、種類或方向不在表上、欄位不合者為 null
 */
export function readMessage(data, from) {
    if (typeof data !== 'string') return null
    let msg
    try {
        msg = JSON.parse(data)
    }
    catch {
        return null
    }
    if (!isObj(msg) || typeof msg.type !== 'string' || !Object.hasOwn(MESSAGES, msg.type)) return null
    const def = MESSAGES[msg.type]
    if (def.from !== 'both' && def.from !== from) return null
    const { type, ...rest } = msg
    if (!isShape(rest, def.fields)) return null
    if (type === 'end' && !(from === 'plugin' ? END_BY_PLUGIN : END_BY_SERVER).includes(msg.reason)) return null
    return msg
}

/**
 * 指令之參數是否合格
 *
 * @param {String} op 指令名稱，須為表上所列者
 * @param {Object} args 參數
 * @returns {Boolean}
 */
export function isArgs(op, args) {
    return Object.hasOwn(OPS, op) && isShape(args, OPS[op])
}

/**
 * 配對碼之格式：16～256 個可印字元，不含空白
 *
 * @param {*} v
 * @returns {Boolean}
 */
export function isToken(v) {
    return typeof v === 'string' && /^[\x21-\x7e]{16,256}$/.test(v)
}

/**
 * 伺服器位址正規化：只接受 http、https 之位址，不含帳密、路徑、查詢字串
 *
 * @param {*} v
 * @returns {String} 如 `http://127.0.0.1:7000`；無效者為空字串
 */
export function toServerOrigin(v) {
    let u
    try {
        u = new URL(typeof v === 'string' ? v.trim() : '')
    }
    catch {
        return ''
    }
    const isBare = u.pathname === '/' && u.search === '' && u.hash === '' && u.username === '' && u.password === ''
    return ['http:', 'https:'].includes(u.protocol) && isBare ? u.origin : ''
}

// 訊息之種類，供測試與文件逐項比對
export const MESSAGE_TYPES = Object.freeze(Object.entries(MESSAGES).map(([type, { from }]) => ({ type, from })))
