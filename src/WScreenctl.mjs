import Hapi from '@hapi/hapi'
import get from 'lodash-es/get.js'
import genErr from 'wsemi/src/genErr.mjs'
import pmTimeout from 'wsemi/src/pmTimeout.mjs'
import cache from 'wsemi/src/cache.mjs'
import isbol from 'wsemi/src/isbol.mjs'
import isfun from 'wsemi/src/isfun.mjs'
import fsGetAbsPath from 'wsemi/src/fsGetAbsPath.mjs'
import getOptReader from 'wsemi/src/getOptReader.mjs'
import { errTextMasked } from './util/errText.mjs'
import { normalizeKey } from './util/keyAlias.mjs'
import exitAll, { listenExit, unlistenExit } from './util/exitAll.mjs'
import genLane from './util/genLane.mjs'
import splitKeys from './util/splitKeys.mjs'
import bkLinux from './backend/bkLinux.mjs'
import bkWin from './backend/bkWin.mjs'
import ChromeManager from './chromeManager.mjs'
import genGate from './genGate.mjs'
import createPluginLink from './pluginLink.mjs'
import createPluginManager from './pluginManager.mjs'
import { PATH } from './plugin/core/protocol.js'
import genRouteFactory from './routeFactory.mjs'
import * as S from './schemas.mjs'
import { ENV_NAMES, checkOpt, resolvePort, resolveUserData, resolveDriver, resolveSecurity, describeSecurity, persistToken } from './security.mjs'
import { createAuditLogger, summarizeParams } from './auditLog.mjs'


const PAGE_BTN = { 1: 'left', 2: 'middle', 3: 'right' }
const PAGE_SCROLL_STEP = 100

// 寫出自動產生之權杖；寫不出者沒有人讀得到，等於無法使用：停掉並拒絕啟動
async function saveToken(server, { file, token, replace, what, optName, envName }) {
    try {
        persistToken(file, token, { replace })
    }
    catch (err) {
        await server.stop({ timeout: 3000 }).catch(() => {})
        const why = err && err.code === 'EEXIST'
            ? `the file was created by another process while this one was starting (give each instance its own ${optName}, or restart to read it)`
            : errTextMasked(err)
        throw genErr('SCREENCTL_CONFIG', `refusing to start: cannot write generated ${what} to "${file}": ${why}. Set option "${optName}" / env ${envName} to a writable path, or provide a ${what}.`)
    }
}


/**
 * 啟動 w-screenctl 服務，對外提供 REST API 控制作業系統桌面（滑鼠、鍵盤、截圖）與 Chrome 瀏覽器
 *
 * 跨平台支援：Linux 走 xdotool / ImageMagick，Windows 走 w-mousekey / AHK；Chrome 控制全平台皆透過 Playwright（經自有套件 w-playwright 啟動，須安裝 Google Chrome）
 *
 * `/chrome/open` 預設以 headless 啟動；需要實體視窗（系統級滑鼠鍵盤 / 系統截圖操作 chrome 時）
 * 得於 payload 送 `opt.headless: false`。啟動一律經 w-playwright：命令列恰一個 `--disable-features`
 * （Playwright 預設＋`AutofillAiWalletPrivatePasses`＋`Translate`），避免 Windows 上 Chrome 153 起每次啟動即累計一次錯誤密碼而鎖住帳號；
 * 環境變數 `PWDEBUG`（inspector 模式）、`SELENIUM_REMOTE_URL` 不支援（需啟動 Chrome 之 `/chrome/open` 失敗）；啟動失敗之 `error` 為 w-playwright 之固定詞彙
 *
 * 第二種驅動（`driver: 'plugin'`）不啟動 Chrome：使用者於自己之瀏覽器安裝本套件之外掛（`src/exportPlugin.mjs` 匯出資料夾）並按下允許後，同一批 `/chrome/*` 於該分頁執行；
 * 連線端點為同一埠之 `/plugin`（WebSocket，雙方以配對碼互證，配對碼不傳送）。沒有受控分頁時 `/chrome/open` 回 503 `CHROME_NOT_OPEN`（`retry` 為 `never`），須由使用者允許
 *
 * 零信任設計：caller 可任意 retry / 中斷 / agent swap，server 維持自洽狀態。所有 chrome lifecycle
 * 透過 ChromeManager 序列化；所有操作經由 routeFactory 限制同時執行數與時限；所有 payload 經 Joi 驗證。
 *
 * 失敗之回覆一律為 `{ ok: false, error, code, retry }` 加對應之狀態碼：欄位不合與鍵名不認得 400 `VALIDATION`、Chrome 未開啟 503 `CHROME_NOT_OPEN`、
 * 名額已滿或等候逾時 503 `BUSY`／`QUEUE_TIMEOUT`、停止中 503 `STOPPING`、逾時 504 `TIMEOUT`、Chrome 關閉失敗或未關完 500 `CLOSE_FAILED`、其餘操作失敗 500 `UNKNOWN`。
 * `error` 為固定文字，不帶例外原文（`/chrome/evaluate` 之腳本自己之錯誤除外）；原文見 `logDetail`、`funLog`
 *
 * 預設安全（請求之驗證由自有套件 w-serv-gate 負責，每條路由皆宣告誰能使用）：
 * - 只綁 127.0.0.1；綁其他位址須自行提供 token，否則拒絕啟動（丟出 code 為 SCREENCTL_CONFIG 之 Error）
 * - 除 `GET /health` 外所有端點須 `Authorization: Bearer <token>`（定時比較）。token 未給時啟動自動產生並寫入 token 檔
 * - 預設不開 CORS；Host 標頭須為本機名稱（擋 DNS rebinding）；帶 Origin 之請求預設一律拒絕，可由 `allowedOrigins` 放行白名單
 * - `/chrome/evaluate` 預設關閉（403），須 `enableEvaluate` 顯式開啟
 * - 請求目標不含路徑或無法解析者（通過 Host／Origin 檢查後）回 400，`code` 為 `BAD_REQUEST`，不論有無 token
 * 安全選項優先序皆為：選項 > 環境變數 > 預設（`port`、`fdUserData` 維持既有之環境變數優先）
 *
 * 操作紀錄（預設開啟）：每次控制動作（系統級 /keyboard、/mouse、/screenshot，與 /chrome/*）與每次被拒絕之請求（400／401／403）各記一行 JSON 到紀錄檔。
 * 內容：時間（ISO）、方法、路徑、來源 IP、狀態碼、耗時、結果（ok／code）、不含機敏內容之參數摘要（座標、鍵名可記；/keyboard/type 與 /chrome/keyboard/type 只記文字長度；
 * /chrome/evaluate 只記 script 長度與 SHA-256；網址去除查詢字串；單一可印字元之按鍵不記字面）；拒絕事件記拒絕原因（denied）。**token、請求本體一律不記**。
 * 紀錄檔超過上限即輪替；寫檔失敗不影響請求（console 警告一次）。可關閉系統級端點（`enableSystem: false`）供只需操控 Chrome 之情境。
 *
 * @param {Object} [opt={}] 輸入設定物件，須為一般物件。未給（undefined／null）為全部用預設；給了而非一般物件（陣列、字串、類別實例等）即拒絕啟動（丟出 code 為 SCREENCTL_CONFIG 之 Error）
 * @param {Integer} [opt.port=7000] 服務監聽 port（1~65535 之整數，不含 0；數字或十進位數字字串），優先序：env PORT > opt.port > 7000。未給（undefined／null／空白字串）才使用下一個來源；給了而無效即拒絕啟動（丟出 code 為 SCREENCTL_CONFIG 之 Error，不再改用 7000）
 * @param {String} [opt.fdUserData] Chrome user data 資料夾路徑，優先序：env CHROME_USER_DATA > opt.fdUserData > 當前工作路徑下的 ./user_data；相對路徑以啟動服務當時之工作目錄為準。選項未給（undefined／null）才使用預設；給了而無效（非字串、空字串、純空白、含 NUL 字元）即拒絕啟動（丟出 code 為 SCREENCTL_CONFIG 之 Error）。環境變數為空字串或純空白視為未給；環境變數已給時不檢查選項
 * @param {String} [opt.driver='playwright'] `/chrome/*` 之驅動，優先序：opt.driver > env SCREENCTL_DRIVER > `'playwright'`。`'playwright'` 由本服務啟動 Chrome；`'plugin'` 由使用者之瀏覽器外掛執行，不啟動 Chrome，亦不讀 fdUserData。其他值拒絕啟動（丟出 code 為 SCREENCTL_CONFIG 之 Error）
 * @param {String} [opt.pluginToken] 外掛之配對碼（格式同 opt.token，不得與它相同），優先序：opt.pluginToken > env SCREENCTL_PLUGIN_TOKEN > 配對碼檔 > 自動產生（僅迴路位址）。只在 driver 為 `'plugin'` 時讀取
 * @param {String} [opt.pluginTokenFile] 配對碼檔路徑，優先序：opt.pluginTokenFile > env SCREENCTL_PLUGIN_TOKEN_FILE > `<家目錄>/.w-screenctl/plugin-token-<port>`（host 非預設時為 `plugin-token-<host>-<port>`）。檔案存在即讀取其內容，不存在才產生並寫入：重新啟動後使用者不必重新配對。無效值之處置與檔案權限同 opt.tokenFile。只在 driver 為 `'plugin'` 時讀取
 * @param {String} [opt.host='127.0.0.1'] 監聽位址，優先序：opt.host > env SCREENCTL_HOST > 127.0.0.1。非迴路位址（如 0.0.0.0）且未提供 token 時拒絕啟動
 * @param {String} [opt.token] Bearer token（16~256 個可印字元、不含空白），優先序：opt.token > env SCREENCTL_TOKEN > token 檔 > 自動產生（僅迴路位址）。無法以任何值停用驗證
 * @param {String} [opt.tokenFile] token 檔路徑，優先序：opt.tokenFile > env SCREENCTL_TOKEN_FILE。檔案存在則讀取其內容為 token；不存在（且為迴路位址）則自動產生並寫入該檔；皆未給時寫入 `<家目錄>/.w-screenctl/token-<port>`（host 非預設時為 `token-<host>-<port>`；每次啟動重新產生並以暫存檔原子取代）。選項未給（undefined／null）才往下一個來源找；給了而無效（非字串、空字串、純空白、含 NUL 字元）即拒絕啟動（丟出 code 為 SCREENCTL_CONFIG 之 Error）；已由 opt.token 或 SCREENCTL_TOKEN 給 token 時不使用也不檢查。明指之檔只新建、不覆寫（啟動期間被他人先建立即拒絕啟動）。權限：POSIX 為 0600，Windows 依資料夾 ACL
 * @param {Boolean} [opt.enableEvaluate=false] 是否開啟 `POST /chrome/evaluate`（任意 JS 執行），優先序：opt.enableEvaluate > env SCREENCTL_ENABLE_EVALUATE（1/true/yes/on）> 關閉
 * @param {Boolean} [opt.enableSystem=true] 是否開啟系統級端點（`/screenshot`、`/mouse/*`、`/keyboard/*`；操控真實桌面），優先序：opt.enableSystem > env SCREENCTL_ENABLE_SYSTEM（0/false/no/off 關閉）> 開啟。關閉時這 7 條端點回 403 `SYSTEM_DISABLED`（須先通過 token 驗證）並記入操作紀錄；`/chrome/*`（含頁面級滑鼠鍵盤）不受影響
 * @param {Boolean} [opt.auditLog=true] 是否寫操作紀錄，優先序：opt.auditLog > env SCREENCTL_AUDIT_LOG > 開啟。關閉時啟動輸出會印警告
 * @param {String} [opt.auditLogFile] 操作紀錄檔路徑，優先序：opt.auditLogFile > env SCREENCTL_AUDIT_LOG_FILE > `<家目錄>/.w-screenctl/audit-<port>.jsonl`（與 token 檔同目錄；host 非預設時為 `audit-<host>-<port>.jsonl`）。選項給了而無效之處置同 tokenFile，不論 auditLog 是否關閉都檢查。檔案於首次寫入才建立；POSIX 為 0600（目錄 0700）。一個紀錄檔請只給一個實例寫入
 * @param {Integer} [opt.auditLogMaxBytes=5242880] 單一紀錄檔上限（位元組，1024~1073741824），優先序：opt.auditLogMaxBytes > env SCREENCTL_AUDIT_LOG_MAX_BYTES。超過即輪替
 * @param {Integer} [opt.auditLogKeep=5] 輪替保留份數（0~100；`audit.jsonl.1` 為最新的舊檔），優先序：opt.auditLogKeep > env SCREENCTL_AUDIT_LOG_KEEP。總量上限約 (keep + 1) × auditLogMaxBytes；0＝不留舊檔
 * @param {Array<String>|String} [opt.allowedOrigins=[]] 允許跨站呼叫之 Origin 白名單（`scheme://host[:port]`，可為陣列或逗號分隔字串，元素須為字串；不接受 `*`、`null`、含路徑者，並正規化成瀏覽器送出之 Origin 表示法），優先序：opt.allowedOrigins > env SCREENCTL_ALLOWED_ORIGINS。空字串、純空白與元素皆為空白之陣列視為未給（改用環境變數）；空陣列為明確指定不放行任何 Origin（不看環境變數）。預設空＝帶 Origin 之請求一律 403 且不輸出 CORS 標頭
 * @param {Integer} [opt.maxConcurrent=10] 頁面截圖、導頁、evaluate 合計之同時執行數（1~4294967295）。頁面輸入、系統級輸入、系統截圖、Chrome 開關四類各一次只執行一個，不受此設定影響。給了而無效者改用預設（以下四項同）
 * @param {Integer} [opt.maxQueue=50] 每一類操作之等候數（0~4294967295；0 為不等候）；已滿即回 503 `BUSY`
 * @param {Integer} [opt.queueTimeoutMs=60000] 等候開始執行之最長毫秒數（1~2147483647）；逾時回 503 `QUEUE_TIMEOUT`，該操作不執行
 * @param {Boolean} [opt.logDetail=false] 伺服端紀錄是否輸出例外原文。原文可能含網址、頁面文字與送出之文字（可能是密碼），只在排查問題時開啟
 * @param {Function} [opt.funLog] 伺服端紀錄之輸出函數 `(label, safe, detail) => {}`：label 為標籤、safe 為不含原文之摘要、detail 為例外原文；給了即不寫主控台，未給則寫主控台（只輸出摘要，另見 logDetail）
 * @param {Boolean} [opt.debug=false] 恰為 true 時，maxConcurrent、maxQueue、queueTimeoutMs、logDetail、funLog 給了而無效者各提示一次（不含所給之值）
 * @param {Object} [opt.backend] 進階／測試用：以替身取代系統級後端（須提供 screenshot、mouseClick、mouseDblClick、mouseDrag、mouseScroll、keyboardKey、keyboardType、getMemoryInfo）；預設依平台使用 bkWin／bkLinux。`keyboardType(text, { isLate })` 之 `isLate()` 於時限到期後為 true，分段送出者須於每段之前檢查
 * @param {Object} [opt.chromeManager] 進階／測試用：以替身取代 Chrome 管理器（須提供 isOpen、snapshot、withPage、open、close、shutdown）；預設使用內建 ChromeManager
 * @param {Array<String>|String} [opt.allowedHosts=[]] 額外允許之 Host 標頭主機名稱（例：反向代理之對外名稱），優先序：opt.allowedHosts > env SCREENCTL_ALLOWED_HOSTS。空字串、純空白與元素皆為空白之陣列視為未給（改用環境變數）；空陣列為明確指定不追加（不看環境變數）。綁迴路位址時另內建 localhost、127.0.0.1、[::1]；綁非迴路位址且未設時不檢查 Host
 * @returns {Promise<Server>} Hapi server 實例。要自加路由者須用 `server.app.gate.route({ …, gate: 'public' })` 或 `gate: 'login'`（須 token）；直接以 `server.route` 加入者一律回 403 `UNDECLARED`。`server.app.gate.table()` 列出全部路由與其宣告
 */
async function WScreenctl(opt = {}) {

    // 設定物件給了而非一般物件即以 SCREENCTL_CONFIG 拒絕啟動（先於其他設定，不讀取檔案、不佔用 port）
    checkOpt(opt)

    // 監聽埠：env PORT > opt.port > 7000；未給（undefined／null／空白字串）才往下一個來源找，給了而無效（非 1~65535 之整數）即以 SCREENCTL_CONFIG 拒絕啟動
    const port = resolvePort(get(opt, 'port', null), process.env.PORT)

    // opt.backend：進階／測試用，以替身取代系統級後端（screenshot、mouse*、keyboard*、getMemoryInfo），測試才不必真的操作桌面
    const backend = get(opt, 'backend', null) || (process.platform === 'win32' ? bkWin : bkLinux)

    // 驅動：選項 > 環境變數 > playwright；其他值拒絕啟動。給了 opt.chromeManager 替身者以替身為準，不建立外掛之連線端點
    const driver = resolveDriver(get(opt, 'driver', null), process.env[ENV_NAMES.driver])
    const standIn = get(opt, 'chromeManager', null)
    const isPlugin = driver === 'plugin' && !standIn

    // Chrome user data 資料夾：env CHROME_USER_DATA > opt.fdUserData > ./user_data；選項給了而無效即以 SCREENCTL_CONFIG 拒絕啟動（寫入目標，不靜默改用預設）
    // 相對路徑於啟動當下定案（UDD-03）：開啟 Chrome 時才使用，其間行程之工作目錄可能已切換；/chrome/open 之 userData 為相對路徑者亦以啟動當時之工作目錄 cwdStart 為準
    const cwdStart = fsGetAbsPath('.')
    // 外掛驅動不啟動 Chrome，不讀此設定
    const fdUserData = driver === 'plugin' ? '' : fsGetAbsPath(resolveUserData(get(opt, 'fdUserData', null), process.env.CHROME_USER_DATA))

    // 安全設定須在綁 port 之前解析：設定有誤或不安全（例：綁非迴路位址卻無 token）即拒絕啟動
    const sec = resolveSecurity(opt, process.env, { port, driver: isPlugin ? 'plugin' : 'playwright' })

    // 名額與紀錄之選項：給了而無效者改用預設，不拒絕啟動
    const rd = getOptReader('w-screenctl', opt)
    const maxConcurrent = rd.int('maxConcurrent', 10, { use: 'count', min: 1 }, 'an integer from 1 to 4294967295')
    const maxQueue = rd.int('maxQueue', 50, { use: 'count' }, 'an integer from 0 to 4294967295')
    const queueTimeoutMs = rd.int('queueTimeoutMs', 60000, { use: 'timer', min: 1 }, 'an integer from 1 to 2147483647')
    const logDetail = rd('logDetail', false, isbol, 'a boolean', 'false')
    const funLog = rd('funLog', undefined, isfun, 'a function', 'console')

    const gate = genGate(sec, { logDetail, funLog })

    // 操作紀錄之寫入器；寫入之時機見下方。redact：目前的 token 全文，寫檔前自整行清除（不論它經由哪個載體進到紀錄項）
    const audit = sec.audit.enabled ? createAuditLogger({ ...sec.audit, redact: [sec.token, ...(sec.plugin ? [sec.plugin.token] : [])] }) : null
    const record = (event, o) => audit && audit.recordPlugin(event, o)

    // opt.chromeManager：進階／測試用，以替身取代 Chrome 管理器（isOpen、snapshot、withPage、open、close、shutdown），測試才不必啟動 Chrome
    const pluginLink = isPlugin ? createPluginLink({ token: sec.plugin.token, record }) : null
    const genManager = () => (isPlugin ? createPluginManager({ link: pluginLink, record, logDetail, funLog }) : new ChromeManager({ logDetail, funLog }))
    const chromeManager = standIn || genManager()

    // ── Hapi 伺服器 ──────────────────────────────────────────

    const server = Hapi.server({
        port,
        host: sec.host,
        ...(pluginLink ? { listener: pluginLink.listener, autoListen: true } : {}),
        // 來源位址於請求建立時即取下：Host 格式不合者由 hapi 在所有 onRequest 擴充之前即擋下（下方之 auditIp 執行不到），
        // 該類請求之操作紀錄仍須記得來源位址（客戶端中途斷線後 socket 位址即不可得）
        info: { remote: true },
        routes: {
            payload: { maxBytes: 10 * 1024 * 1024 },
            validate: {
                failAction: (req, h, err) => {
                    throw gate.genFail('VALIDATION', 400, err.message) // Joi 之訊息只含欄位名與規則，不含輸入值
                },
            },
        },
    })

    // 操作紀錄：onPreHandler（驗證之後）取不含機敏內容之參數摘要；response 事件（涵蓋被關卡拒絕之請求）寫一行 JSONL。
    // 紀錄器內任何失敗都不丟出（不得影響請求）
    if (audit) {
        // 來源位址須在請求一開始就取下（須先於 gate.attach 註冊，否則被關卡拒絕之請求不會執行到）：客戶端中途斷線後 socket 位址即不可得
        server.ext('onRequest', (request, h) => {
            try {
                request.app.auditIp = request.info.remoteAddress
            }
            catch {}
            return h.continue
        })
    }

    // 關卡：Host、Origin、權杖、功能開關之驗證，以及全部失敗之回覆；沒有經 gate.route 宣告之路由一律拒絕
    gate.attach(server)

    if (audit) {
        server.ext('onPreHandler', (request, h) => {
            try {
                request.app.auditParams = summarizeParams(request.method, request.route.path, request.payload)
            }
            catch {}
            return h.continue
        })
        server.events.on('response', (request) => audit.record(request, gate.resultOf(request)))
    }

    // 名額：避免單一呼叫端占用整個服務。五類互不影響，每個伺服器實例各一組
    const genOne = (n) => genLane({ maxConcurrent: n, maxQueue, queueTimeoutMs })
    const lanes = {
        lifecycle: genOne(1), // ChromeManager 內已依序，此處限制等候數與等候時間；停止程序之 shutdown() 不經此名額
        pageInput: genOne(1), // 同一頁只有一組滑鼠與鍵盤，多步操作不可被插入
        page: genOne(maxConcurrent), // 不與頁面輸入排在一起：evaluate 可能正在等待一次點擊
        systemInput: genOne(1), // 整台機器只有一組滑鼠與鍵盤
        systemScreenshot: genOne(1), // 每次起一個外部程式並寫暫存檔；不與系統輸入排在一起，長文字輸入中仍可截圖觀察
    }
    // 停止時等候者立即得 503，執行中者照常做完；其後送來之操作於關閉 Chrome 期間亦得 503，伺服器停止接收後則連線被拒。再次啟動時重新開放。
    // 停止程序於一開始即呼叫（見下方之 finish），onPreStop 給直接呼叫 server.stop() 者；重複呼叫沒有副作用
    const stopLanes = () => Object.values(lanes).forEach((lane) => lane.stop())
    server.ext('onPreStop', stopLanes)
    server.ext('onPreStart', () => Object.values(lanes).forEach((lane) => lane.open()))

    const { genOp, genPageOp } = genRouteFactory(gate, chromeManager)

    // 一條路由之定義；access 為誰能使用（見 genGate）
    const genRoute = (method, path, access, handler, payload) => ({
        method,
        path,
        gate: access,
        options: {
            cors: { maxAge: 600, credentials: false }, // 只在 allowedOrigins 非空時才輸出 CORS 標頭
            ...(payload ? { validate: { payload } } : {}),
        },
        handler,
    })
    const EVALUATE = { can: 'evaluate' } // 任意 JS 執行，預設關閉
    const SYSTEM = { can: 'system' } // 操控真實桌面，可由 enableSystem=false 整批關閉

    // ─── Chrome 生命週期路由 ────────────────────────────────

    gate.route([

        genRoute('POST', '/chrome/open', 'login', genOp('chrome/open', lanes.lifecycle, async (p) => {
            const r = await chromeManager.open({
                url: p.url,
                mode: p.mode,
                window: p.window,
                viewport: p.viewport,
                userDataDir: p.userData ? fsGetAbsPath(p.userData, { cwd: cwdStart }) : fdUserData,
                opt: p.opt || {}, // opt 含 headless（預設 true）/ disableGpu / disableSandbox / deviceScaleFactor，透傳給 launch
            })
            return { ok: true, ...r }
        }), S.schemaChromeOpen),

        genRoute('GET', '/chrome', 'login', () => chromeManager.snapshot()),

        genRoute('DELETE', '/chrome', 'login', genOp('chrome/delete', lanes.lifecycle, async () => {
            const r = await chromeManager.close()
            return { ok: true, ...r }
        })),

    ])

    // ─── Chrome 頁面操作 ────────────────────────────────────

    gate.route([

        genRoute('POST', '/chrome/screenshot', 'login', genPageOp('chrome/screenshot', lanes.page, async (page) => {
            const buf = await page.screenshot({ fullPage: false, timeout: 5000 })
            return { ok: true, image: buf.toString('base64'), format: 'png' }
        })),

        genRoute('POST', '/chrome/navigate', 'login', genPageOp('chrome/navigate', lanes.page, async (page, p) => {
            await page.goto(p.url, { waitUntil: 'commit', timeout: 15000 })
            return { ok: true, url: page.url() }
        }), S.schemaChromeNavigate),

        // 逾時（5 秒）之訊息為 `evaluate timeout[5000ms]`；頁內腳本無法取消，逾時後仍可能在頁內續跑
        genRoute('POST', '/chrome/evaluate', EVALUATE, genPageOp('chrome/evaluate', lanes.page, async (page, p) => {
            const result = await pmTimeout(Promise.resolve(page.evaluate(p.script)), 5000, { label: 'evaluate' })
            return { ok: true, result }
        }, { isScript: true }), S.schemaChromeEvaluate),

    ])

    // ─── Chrome 頁面級輸入 ──────────────────────────────────

    gate.route([

        genRoute('POST', '/chrome/mouse/click', 'login', genPageOp('chrome/mouse/click', lanes.pageInput, async (page, p) => {
            await page.mouse.click(p.x, p.y, { button: PAGE_BTN[p.button] })
            return { ok: true }
        }), S.schemaChromeMouseClick),

        genRoute('POST', '/chrome/mouse/dblclick', 'login', genPageOp('chrome/mouse/dblclick', lanes.pageInput, async (page, p) => {
            await page.mouse.dblclick(p.x, p.y)
            return { ok: true }
        }), S.schemaChromeMouseDblClick),

        genRoute('POST', '/chrome/mouse/drag', 'login', genPageOp('chrome/mouse/drag', lanes.pageInput, async (page, p, step) => {
            const button = PAGE_BTN[p.button]
            await page.mouse.move(p.fromX, p.fromY)
            if (step.isLate()) return
            step.setRelease(() => page.mouse.up({ button })) // 呼叫 down 之前登記：down 自己失敗或沒有完成時也要放開
            await page.mouse.down({ button })
            if (step.isLate()) return
            await page.mouse.move(p.toX, p.toY)
            if (step.isLate()) return
            await page.mouse.up({ button })
            step.setRelease(null)
            return { ok: true }
        }), S.schemaChromeMouseDrag),

        genRoute('POST', '/chrome/mouse/scroll', 'login', genPageOp('chrome/mouse/scroll', lanes.pageInput, async (page, p, step) => {
            const dist = PAGE_SCROLL_STEP * p.amount
            const [dx, dy] = { up: [0, -dist], down: [0, dist], left: [-dist, 0], right: [dist, 0] }[p.direction]
            await page.mouse.move(p.x, p.y)
            if (step.isLate()) return
            await page.mouse.wheel(dx, dy)
            return { ok: true }
        }), S.schemaChromeMouseScroll),

        genRoute('POST', '/chrome/keyboard/key', 'login', genPageOp('chrome/keyboard/key', lanes.pageInput, async (page, p, step) => {
            // 組合鍵按到一半失敗時，已按下之各鍵不會自行放開。依序逐鍵放開，遇第一個失敗即停：
            // 不認得之鍵名必在此失敗，其後各鍵從未按下，不使頁面收到沒有按下之鍵之 keyup
            step.setRelease(async (isOver) => {
                for (const k of splitKeys(p.keys)) {
                    if (isOver()) return
                    await page.keyboard.up(k)
                }
            })
            await page.keyboard.press(p.keys)
            return { ok: true }
        }), S.schemaChromeKeyboardKey),

        genRoute('POST', '/chrome/keyboard/type', 'login', genPageOp('chrome/keyboard/type', lanes.pageInput, async (page, p) => {
            await page.keyboard.type(p.text)
            return { ok: true }
        }), S.schemaChromeKeyboardType),

    ])

    // ─── 系統級控制 ─────────────────────────────────────────

    gate.route([

        genRoute('POST', '/screenshot', SYSTEM, genOp('screenshot', lanes.systemScreenshot, async (p) => {
            const image = await backend.screenshot(p.region || null)
            return { ok: true, image, format: 'png' }
        }), S.schemaSystemScreenshot),

        genRoute('POST', '/mouse/click', SYSTEM, genOp('mouse/click', lanes.systemInput, async (p) => {
            await backend.mouseClick(p.x, p.y, p.button)
            return { ok: true }
        }), S.schemaSystemMouseClick),

        genRoute('POST', '/mouse/dblclick', SYSTEM, genOp('mouse/dblclick', lanes.systemInput, async (p) => {
            await backend.mouseDblClick(p.x, p.y)
            return { ok: true }
        }), S.schemaSystemMouseDblClick),

        genRoute('POST', '/mouse/drag', SYSTEM, genOp('mouse/drag', lanes.systemInput, async (p) => {
            await backend.mouseDrag(p.fromX, p.fromY, p.toX, p.toY, p.button)
            return { ok: true }
        }), S.schemaSystemMouseDrag),

        genRoute('POST', '/mouse/scroll', SYSTEM, genOp('mouse/scroll', lanes.systemInput, async (p) => {
            await backend.mouseScroll(p.x, p.y, p.direction, p.amount)
            return { ok: true }
        }), S.schemaSystemMouseScroll),

        genRoute('POST', '/keyboard/key', SYSTEM, genOp('keyboard/key', lanes.systemInput, async (p) => {
            await backend.keyboardKey(normalizeKey(p.keys))
            return { ok: true }
        }), S.schemaSystemKeyboardKey),

        genRoute('POST', '/keyboard/type', SYSTEM, genOp('keyboard/type', lanes.systemInput, async (p, step) => {
            await backend.keyboardType(p.text, { isLate: step.isLate })
            return { ok: true }
        }), S.schemaSystemKeyboardType),

    ])

    // ─── 健康檢查（30s cache） ───────────────────────────────

    function fmtBytes(bytes) {
        if (bytes >= 1073741824) return (bytes / 1073741824).toFixed(1) + 'GB'
        return (bytes / 1048576).toFixed(0) + 'MB'
    }

    // 記憶體資訊快取（wsemi cache，每個伺服器實例一份）：30 秒內回同一份結果（自查詢開始起算）；
    // 快取過期後並行之請求共用「執行中之那一次查詢」（不各自呼叫後端）；查詢失敗（拋錯）或後端無資料（null）皆不入快取，下一個請求重新查詢
    const HEALTH_TTL = 30000
    const healthCache = cache()
    const queryHealthMemory = async () => {
        const m = await backend.getMemoryInfo()
        if (!m) throw new Error('memory info unavailable') // 無資料不入快取（getProxy 只對 reject 不快取）；由 /health 處理器收斂為 memory: null
        return {
            total: fmtBytes(m.total),
            used: fmtBytes(m.used),
            available: fmtBytes(m.available),
            chromeRSS: fmtBytes(m.chromeRSS),
        }
    }
    const getHealthMemory = () => healthCache.getProxy('memory', { fun: queryHealthMemory, inputs: [], timeExpired: HEALTH_TTL })

    // 唯一免 token 之路由；仍受 Host／Origin 檢查
    gate.route(genRoute('GET', '/health', 'public', async () => {
        const memory = await getHealthMemory().catch(() => null)
        return {
            status: 'ok',
            platform: process.platform,
            chrome: chromeManager.snapshot().state,
            uptime: process.uptime(),
            memory,
        }
    }))

    // 外掛之連線端點：升級之請求由連線端點接手，並以本路由經關卡判定 Host（見 pluginLink.mjs）；直接呼叫者回 426
    if (pluginLink) {
        gate.route(genRoute('GET', PATH, 'public', (request, h) => {
            if (request.app.isUpgrade === true) return h.response().code(204)
            throw gate.genFail('UPGRADE_REQUIRED', 426, 'this path is for the browser extension (WebSocket)')
        }))
        pluginLink.attach(server)
        server.ext('onPreStop', pluginLink.stop)
    }

    server.app.gate = { route: gate.route, table: gate.table }

    await server.start()

    // 自動產生之 token 須在 server 啟動成功（確認 port 無他人占用）後才寫檔，
    // 否則第二個實例因 port 衝突而啟動失敗時，會把執行中實例所用之 token 檔覆寫掉
    if (sec.persist) {
        await saveToken(server, { file: sec.tokenFile, token: sec.token, replace: sec.persistReplace, what: 'token', optName: 'tokenFile', envName: ENV_NAMES.tokenFile })
    }
    if (sec.plugin && sec.plugin.persist) { // 只在檔案不存在時才產生，故一律不覆寫
        await saveToken(server, { file: sec.plugin.file, token: sec.plugin.token, replace: false, what: 'plugin token', optName: 'pluginTokenFile', envName: ENV_NAMES.pluginTokenFile })
    }

    // token 全文不輸出（log 可能被收集）；只告知來源與 token 檔位置
    server.app.screenctl = {
        host: sec.host,
        port: server.info.port,
        loopback: sec.loopback,
        tokenSource: sec.tokenSource,
        tokenFile: sec.tokenFile,
        evaluate: sec.evaluate,
        enableSystem: sec.enableSystem,
        audit: { ...sec.audit },
        allowedOrigins: [...sec.allowedOrigins],
        allowedHosts: [...sec.allowedHosts],
        ...(sec.plugin ? { driver, pluginTokenFile: sec.plugin.file } : {}),
    }
    console.log(`running at ${server.info.uri} (platform=${process.platform})`)
    const { info, warn } = describeSecurity(sec)
    for (const line of info) console.log(line)
    for (const line of warn) console.warn(line)

    // ─── Graceful shutdown ──────────────────────────────────
    //
    // 順序設計：
    //   0. 名額先停：等候者與其後送來之操作立即得 503 STOPPING，關閉 Chrome 期間（可達數十秒）不再開始任何操作；
    //      執行中者照常做完。/health、GET /chrome 不需名額，照常回覆
    //   1. chromeManager.shutdown() 先：拒新 enqueue + 排空既有 + 關 chromium
    //      （若直接 server.stop 先，正在 launch 的 chromium 會變孤兒）
    //   2. server.stop() 後：拒新 HTTP 連線 + 等 in-flight 完成
    //   3. 每個實例各有 60s 硬上限；同一行程之全部實例都收尾（或逾時）後才結束行程（見 util/exitAll.mjs）

    const finish = async () => {
        stopLanes()
        try {
            await chromeManager.shutdown()
        }
        catch (err) {
            console.error('[shutdown] chromeManager.shutdown failed:', errTextMasked(err))
        }
        try {
            await server.stop({ timeout: 10000 })
        }
        catch (err) {
            console.error('[shutdown] server.stop failed:', errTextMasked(err))
        }
    }

    // 停止訊號只在伺服器執行期間監聽：停止後（含使用端直接呼叫 server.stop()）即移除，不再因訊號結束行程；再次啟動時重新監聽
    listenExit(finish)
    server.ext('onPostStart', () => listenExit(finish))
    server.ext('onPostStop', () => unlistenExit(finish))

    server.gracefulShutdown = () => exitAll('manual', finish)

    return server
}


// 只用預設匯出:入口一旦另有具名匯出,rollup 建出之 UMD 即改為 `{ default, … }` 物件,
// `require('w-screenctl')` 與純 Node 之 `import WScreenctl from 'w-screenctl'` 皆拿不到函式
export default WScreenctl
