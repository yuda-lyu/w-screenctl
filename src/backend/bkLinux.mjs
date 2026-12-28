import { readFileSync, unlinkSync } from 'fs'
import execCliDefault from 'wsemi/src/execCli.mjs'
import genErr from 'wsemi/src/genErr.mjs'
import genTmpFilePath from 'wsemi/src/genTmpFilePath.mjs'
import { getChromeRss as getChromeRssDefault } from '../util/chromeRss.mjs'


/**
 * Linux 後端：xdotool（滑鼠、鍵盤）、ImageMagick import（截圖）、free（記憶體）
 *
 * 子程序一律經 wsemi `execCli(程式, 引數陣列, { timeoutMs, env })`（不經 shell；逾時時終止整棵行程樹）。execCli 不拋錯，回傳 `{ ok, error, failReason, errorCode, ... }`：
 * 本模組檢查 `ok`，失敗時只拋**固定詞彙**之 Error（`<程式> failed`、`<程式> unavailable`、`<程式> timeout`，附 code），
 * 訊息與屬性皆不含引數、打字內容、座標、完整指令列或子程序之輸出（打字內容可能是密碼，`HTTP error` 與 console 皆不得外洩）：
 *
 * | 情形 | code | message |
 * | --- | --- | --- |
 * | 逾時（`failReason` 為 `timeout`，或逾時後未能結束之 `stuck`） | `TIMEOUT` | `<程式> timeout` |
 * | 執行檔不存在（`failReason` 為 `error` 且 `errorCode` 為 `ENOENT`） | `BACKEND_UNAVAILABLE` | `<程式> unavailable` |
 * | 其他（非零離開碼、訊號、其他原因無法啟動、引數無效；execCli 回傳異形、無 `failReason` 或拋錯） | `BACKEND_FAILED` | `<程式> failed` |
 *
 * 失敗種類只看 execCli 結果之機器可讀欄位 `failReason` 與 `errorCode`，不比對 `error` 文字，亦不看訊息或輸出文字是否含 "timeout"
 * （打字內容含該字樣時不得被誤判為逾時；`failInfo` 亦以 `err.code === 'TIMEOUT'` 為準）。
 *
 * 逾時時間：除 `type` 外之呼叫固定 5 秒；`xdotool type` 依該段文字長度增加：`min(300000, 5000 + 30 × 字數)` 毫秒（見 {@link typeTimeoutMs}）。
 */

const TIMEOUT_MS = 5000

/** `xdotool type` 逾時之基底（毫秒）：行程啟動、顯示器連線與收尾之餘裕，亦為非 type 之呼叫之固定逾時 */
export const TYPE_TIMEOUT_BASE_MS = TIMEOUT_MS
/** `xdotool type` 每個字元之逾時增量（毫秒）：xdotool 預設按鍵間隔為 12 ms，取 2.5 倍（30 ms）為載入較重之桌面留餘裕 */
export const TYPE_TIMEOUT_PER_CHAR_MS = 30
/** `xdotool type` 逾時上限（毫秒）：卡住之 xdotool 不得無限期占住請求與 Chrome 生命週期以外之後端；超長文字請分段送出 */
export const TYPE_TIMEOUT_MAX_MS = 300000

/**
 * `xdotool type` 一段 ASCII 文字之逾時（毫秒）：`min(300000, 5000 + 30 × 字數)`
 *
 * 固定 5 秒時，約 160 字以上之文字即使 xdotool 運作正常也會被判逾時（xdotool 逐字按鍵，耗時與字數成正比）；
 * 加上限是為避免卡住之 xdotool 無限期占住該次請求。長度非有限非負數時視為 0（回基底）；Infinity 取上限。
 *
 * @param {Number} len 該段文字之字數（JS 字元數；type 段只含可印 ASCII，與字元數相同）
 * @returns {Number} 毫秒（5000 ~ 300000）
 */
export function typeTimeoutMs(len) {
    if (typeof len !== 'number' || !(len > 0)) return TYPE_TIMEOUT_BASE_MS
    return Math.min(TYPE_TIMEOUT_MAX_MS, TYPE_TIMEOUT_BASE_MS + TYPE_TIMEOUT_PER_CHAR_MS * len)
}

// execCli 結果 → 固定詞彙之錯誤：依 failReason、errorCode 分類（不比對 error 文字，不取用結果之任何輸出文字）
function failure(prog, r) {
    const reason = r?.failReason
    if (reason === 'timeout' || reason === 'stuck') return genErr('TIMEOUT', `${prog} timeout`)
    if (reason === 'error' && r.errorCode === 'ENOENT') return genErr('BACKEND_UNAVAILABLE', `${prog} unavailable`)
    return genErr('BACKEND_FAILED', `${prog} failed`)
}

/**
 * 建立 Linux 後端
 *
 * @param {Object} [deps={}] 依賴注入（測試用；預設為 wsemi execCli 與 chromeRss）
 * @param {Function} [deps.execCli] `execCli(prog, args, { timeoutMs, env })`，回傳 `{ ok, stdout, failReason, errorCode, ... }`（失敗種類只讀後兩者，形狀須同 wsemi execCli）
 * @param {String} [deps.display] X 顯示器，預設環境變數 DISPLAY，未設為 `:99`
 * @param {Function} [deps.getChromeRss] 回傳 Chrome 常駐記憶體（位元組）之非同步函數
 * @returns {Object} 後端物件（screenshot、mouseClick、mouseDblClick、mouseDrag、mouseScroll、keyboardKey、keyboardType、getMemoryInfo）
 */
export function createBkLinux(deps = {}) {
    const execCli = deps.execCli || execCliDefault
    const display = deps.display || process.env.DISPLAY || ':99'
    const getChromeRss = deps.getChromeRss || getChromeRssDefault

    // 執行並檢查結果：成功回傳結果物件；失敗（含 execCli 回傳異形或拋錯）一律拋固定詞彙之錯誤
    async function run(prog, args, opt) {
        let r
        try {
            r = await execCli(prog, args, opt)
        }
        catch {
            throw failure(prog, null)
        }
        if (!r || r.ok !== true) throw failure(prog, r)
        return r
    }

    // 需要 X 顯示器之程式（xdotool、import）：DISPLAY 經 execCli 之 env 併入 process.env
    const onDisplay = (prog, args, timeoutMs = TIMEOUT_MS) => run(prog, args, { timeoutMs, env: { DISPLAY: display } })
    const xdotool = (args, timeoutMs) => onDisplay('xdotool', args, timeoutMs)

    async function screenshot(region) {
        const file = genTmpFilePath('png', { prefix: 'sc_' }) // os.tmpdir() 下之唯一檔名，不再依賴固定之共用資料夾
        try {
            const args = region
                ? ['-window', 'root', '-crop', `${region.width}x${region.height}+${region.x}+${region.y}`, file]
                : ['-window', 'root', file]
            await onDisplay('import', args)
            try {
                return readFileSync(file).toString('base64')
            }
            catch {
                throw genErr('BACKEND_FAILED', 'import failed') // 讀檔錯誤含暫存檔路徑，收斂為固定詞彙
            }
        }
        finally {
            try {
                unlinkSync(file)
            }
            catch {}
        }
    }

    // 移動游標之引數：座標可為負（主螢幕左方或上方之螢幕），`--` 使負數不被當成選項
    const moveTo = (x, y, opts = []) => ['mousemove', ...opts, '--', String(x), String(y)]

    async function mouseClick(x, y, button = 1) {
        await xdotool([...moveTo(x, y), 'click', String(button)])
    }

    async function mouseDblClick(x, y) {
        await xdotool([...moveTo(x, y), 'click', '--repeat', '2', '1'])
    }

    async function mouseDrag(fromX, fromY, toX, toY, button = 1) {
        await xdotool([
            ...moveTo(fromX, fromY),
            'mousedown', String(button),
            ...moveTo(toX, toY, ['--sync']),
            'mouseup', String(button),
        ])
    }

    async function mouseScroll(x, y, direction, amount = 3) {
        const btnMap = { up: 4, down: 5, left: 6, right: 7 }
        const btn = btnMap[direction] || 5
        await xdotool([...moveTo(x, y), 'click', '--repeat', String(amount), String(btn)])
    }

    // 單一字元而非英數者（標點、中文等）改寫為 xdotool 之 U<碼點>：xdotool 只認鍵名（minus、U2d），不認字元本身
    const toKeysym = (t) => (t.length === 1 && !/[A-Za-z0-9]/.test(t) ? `U${t.charCodeAt(0).toString(16)}` : t)

    async function keyboardKey(keys) {
        await xdotool(['key', '--', String(keys).split('+').map(toKeysym).join('+')])
    }

    // isLate：路由之時限已到（回覆已送出、名額即將讓出）時為 true，其餘各段不再送出，以免插進下一個操作
    async function keyboardType(text, { isLate = () => false } = {}) {
        // ASCII printable 走 xdotool type，控制字元 (\t \n \r) 對應特殊鍵，其他非 ASCII 走 xdotool key U<codepoint>
        // \r\n 為一次換行（與 Windows 端相同），單獨之 \r、\n 各一次
        const SPECIAL_CTRL = { 0x09: 'Tab', 0x0A: 'Return', 0x0D: 'Return' }
        const parts = []
        let asciiBuffer = ''
        for (const ch of text.replace(/\r\n/g, '\n')) {
            const code = ch.codePointAt(0)
            if (code >= 0x20 && code <= 0x7E) {
                asciiBuffer += ch
            }
            else {
                if (asciiBuffer) {
                    parts.push({ type: 'ascii', text: asciiBuffer })
                    asciiBuffer = ''
                }
                const key = SPECIAL_CTRL[code] || `U${code.toString(16)}`
                parts.push({ type: 'unicode', key })
            }
        }
        if (asciiBuffer) {
            parts.push({ type: 'ascii', text: asciiBuffer })
        }
        for (const part of parts) {
            if (isLate()) return
            if (part.type === 'ascii') {
                // 逾時隨該段文字長度增加（有上限）：xdotool 逐字按鍵，耗時與字數成正比
                await xdotool(['type', '--clearmodifiers', '--', part.text], typeTimeoutMs(part.text.length))
            }
            else {
                await xdotool(['key', part.key])
            }
        }
    }

    async function getMemoryInfo() {
        try {
            const r = await run('free', ['-b'], { timeoutMs: TIMEOUT_MS })
            const mem = r.stdout.trim().split('\n')[1].split(/\s+/)
            const chromeRSS = await getChromeRss()
            return {
                total: parseInt(mem[1], 10),
                used: parseInt(mem[2], 10),
                available: parseInt(mem[6], 10),
                chromeRSS,
            }
        }
        catch {
            return null
        }
    }

    return {
        screenshot,
        mouseClick,
        mouseDblClick,
        mouseDrag,
        mouseScroll,
        keyboardKey,
        keyboardType,
        getMemoryInfo,
    }
}

export default createBkLinux()
