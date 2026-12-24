import Hapi from '@hapi/hapi'
import get from 'lodash-es/get.js'
import genErr from 'wsemi/src/genErr.mjs'
import pmTimeout from 'wsemi/src/pmTimeout.mjs'
import cache from 'wsemi/src/cache.mjs'
import { errText } from './util/errText.mjs'
import { normalizeKey } from './util/keyAlias.mjs'
import bkLinux from './backend/bkLinux.mjs'
import bkWin from './backend/bkWin.mjs'
import ChromeManager from './chromeManager.mjs'
import { systemRoute, chromeRoute, lifecycleRoute } from './routeFactory.mjs'
import * as S from './schemas.mjs'
import { resolvePort, resolveUserData, resolveSecurity, createGate, describeSecurity, persistToken } from './security.mjs'
import { createAuditLogger, summarizeParams } from './auditLog.mjs'


// 系統級路由（滑鼠、鍵盤、桌面截圖）之標記：可由 enableSystem=false 整批關閉（閘門回 403 SYSTEM_DISABLED）
const SYSTEM_APP = { feature: 'system' }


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
 * 零信任設計：caller 可任意 retry / 中斷 / agent swap，server 維持自洽狀態。所有 chrome lifecycle
 * 透過 ChromeManager 序列化；所有路由經由 routeFactory 統一錯誤處理；所有 payload 經 Joi 驗證。
 *
 * 預設安全（1.0.26 之後的版本起；破壞性變更）：
 * - 只綁 127.0.0.1；綁其他位址須自行提供 token，否則拒絕啟動（丟出 code 為 SCREENCTL_CONFIG 之 Error）
 * - 除 `GET /health` 外所有端點須 `Authorization: Bearer <token>`（定時比較）。token 未給時啟動自動產生並寫入 token 檔
 * - 預設不開 CORS；Host 標頭須為本機名稱（擋 DNS rebinding）；帶 Origin 之請求預設一律拒絕，可由 `allowedOrigins` 放行白名單
 * - `/chrome/evaluate` 預設關閉（403），須 `enableEvaluate` 顯式開啟
 * - 請求目標不含路徑者（通過 Host／Origin 檢查後）回 400，`code` 為 `VALIDATION`，不論有無 token
 * 新增之安全選項優先序皆為：選項 > 環境變數 > 預設（`port`、`fdUserData` 維持既有之環境變數優先）
 *
 * 操作紀錄（預設開啟）：每次控制動作（系統級 /keyboard、/mouse、/screenshot，與 /chrome/*）與每次被閘門拒絕之請求（400／401／403）各記一行 JSON 到紀錄檔。
 * 內容：時間（ISO）、方法、路徑、來源 IP、狀態碼、耗時、結果（ok／code）、不含機敏內容之參數摘要（座標、鍵名可記；/keyboard/type 與 /chrome/keyboard/type 只記文字長度；
 * /chrome/evaluate 只記 script 長度與 SHA-256；網址去除查詢字串；單一可印字元之按鍵不記字面）；拒絕事件記拒絕原因（denied）。**token、請求本體一律不記**。
 * 紀錄檔超過上限即輪替；寫檔失敗不影響請求（console 警告一次）。可關閉系統級端點（`enableSystem: false`）供只需操控 Chrome 之情境。
 *
 * @param {Object} [opt={}] 輸入設定物件
 * @param {Integer} [opt.port=7000] 服務監聽 port（1~65535 之整數，不含 0；數字或十進位數字字串），優先序：env PORT > opt.port > 7000。未給（undefined／null／空白字串）才使用下一個來源；給了而無效即拒絕啟動（丟出 code 為 SCREENCTL_CONFIG 之 Error，不再改用 7000）
 * @param {String} [opt.fdUserData] Chrome user data 資料夾路徑，優先序：env CHROME_USER_DATA > opt.fdUserData > 當前工作路徑下的 ./user_data。選項未給（undefined／null）才使用預設；給了而無效（非字串、空字串、純空白、含 NUL 字元）即拒絕啟動（丟出 code 為 SCREENCTL_CONFIG 之 Error）。環境變數為空字串或純空白視為未給；環境變數已給時不檢查選項
 * @param {String} [opt.host='127.0.0.1'] 監聽位址，優先序：opt.host > env SCREENCTL_HOST > 127.0.0.1。非迴路位址（如 0.0.0.0）且未提供 token 時拒絕啟動
 * @param {String} [opt.token] Bearer token（16~256 個可印字元、不含空白），優先序：opt.token > env SCREENCTL_TOKEN > token 檔 > 自動產生（僅迴路位址）。無法以任何值停用驗證
 * @param {String} [opt.tokenFile] token 檔路徑，優先序：opt.tokenFile > env SCREENCTL_TOKEN_FILE。檔案存在則讀取其內容為 token；不存在（且為迴路位址）則自動產生並寫入該檔；皆未給時寫入 `<家目錄>/.w-screenctl/token-<port>`（host 非預設時為 `token-<host>-<port>`；每次啟動重新產生並以暫存檔原子取代）。明指之檔只新建、不覆寫（啟動期間被他人先建立即拒絕啟動）。權限：POSIX 為 0600，Windows 依資料夾 ACL
 * @param {Boolean} [opt.enableEvaluate=false] 是否開啟 `POST /chrome/evaluate`（任意 JS 執行），優先序：opt.enableEvaluate > env SCREENCTL_ENABLE_EVALUATE（1/true/yes/on）> 關閉
 * @param {Boolean} [opt.enableSystem=true] 是否開啟系統級端點（`/screenshot`、`/mouse/*`、`/keyboard/*`；操控真實桌面），優先序：opt.enableSystem > env SCREENCTL_ENABLE_SYSTEM（0/false/no/off 關閉）> 開啟。關閉時這 7 條端點回 403 `SYSTEM_DISABLED`（須先通過 token 驗證）並記入操作紀錄；`/chrome/*`（含頁面級滑鼠鍵盤）不受影響
 * @param {Boolean} [opt.auditLog=true] 是否寫操作紀錄，優先序：opt.auditLog > env SCREENCTL_AUDIT_LOG > 開啟。關閉時啟動輸出會印警告
 * @param {String} [opt.auditLogFile] 操作紀錄檔路徑，優先序：opt.auditLogFile > env SCREENCTL_AUDIT_LOG_FILE > `<家目錄>/.w-screenctl/audit-<port>.jsonl`（與 token 檔同目錄；host 非預設時為 `audit-<host>-<port>.jsonl`）。檔案於首次寫入才建立；POSIX 為 0600（目錄 0700）。一個紀錄檔請只給一個實例寫入
 * @param {Integer} [opt.auditLogMaxBytes=5242880] 單一紀錄檔上限（位元組，1024~1073741824），優先序：opt.auditLogMaxBytes > env SCREENCTL_AUDIT_LOG_MAX_BYTES。超過即輪替
 * @param {Integer} [opt.auditLogKeep=5] 輪替保留份數（0~100；`audit.jsonl.1` 為最新的舊檔），優先序：opt.auditLogKeep > env SCREENCTL_AUDIT_LOG_KEEP。總量上限約 (keep + 1) × auditLogMaxBytes；0＝不留舊檔
 * @param {Array<String>|String} [opt.allowedOrigins=[]] 允許跨站呼叫之 Origin 白名單（`scheme://host[:port]`，可為陣列或逗號分隔字串，元素須為字串；不接受 `*`、`null`、含路徑者，並正規化成瀏覽器送出之 Origin 表示法），優先序：opt.allowedOrigins > env SCREENCTL_ALLOWED_ORIGINS。預設空＝帶 Origin 之請求一律 403 且不輸出 CORS 標頭
 * @param {Object} [opt.backend] 進階／測試用：以替身取代系統級後端（須提供 screenshot、mouseClick、mouseDblClick、mouseDrag、mouseScroll、keyboardKey、keyboardType、getMemoryInfo）；預設依平台使用 bkWin／bkLinux
 * @param {Object} [opt.chromeManager] 進階／測試用：以替身取代 Chrome 管理器（須提供 isOpen、snapshot、withPage、open、close、shutdown）；預設使用內建 ChromeManager
 * @param {Array<String>|String} [opt.allowedHosts=[]] 額外允許之 Host 標頭主機名稱（例：反向代理之對外名稱），優先序：opt.allowedHosts > env SCREENCTL_ALLOWED_HOSTS。綁迴路位址時另內建 localhost、127.0.0.1、[::1]；綁非迴路位址且未設時不檢查 Host
 * @returns {Promise<Server>} Hapi server 實例
 */
async function WScreenctl(opt = {}) {

    // 監聽埠：env PORT > opt.port > 7000；未給（undefined／null／空白字串）才往下一個來源找，給了而無效（非 1~65535 之整數）即以 SCREENCTL_CONFIG 拒絕啟動
    const port = resolvePort(get(opt, 'port', null), process.env.PORT)

    // opt.backend：進階／測試用，以替身取代系統級後端（screenshot、mouse*、keyboard*、getMemoryInfo），測試才不必真的操作桌面
    const backend = get(opt, 'backend', null) || (process.platform === 'win32' ? bkWin : bkLinux)

    // Chrome user data 資料夾：env CHROME_USER_DATA > opt.fdUserData > ./user_data；選項給了而無效即以 SCREENCTL_CONFIG 拒絕啟動（寫入目標，不靜默改用預設）
    const fdUserData = resolveUserData(get(opt, 'fdUserData', null), process.env.CHROME_USER_DATA)

    // 安全設定須在綁 port 之前解析：設定有誤或不安全（例：綁非迴路位址卻無 token）即拒絕啟動
    const sec = resolveSecurity(opt, process.env, { port })
    const gate = createGate(sec)

    // opt.chromeManager：進階／測試用，以替身取代 Chrome 管理器（isOpen、snapshot、withPage、open、close、shutdown），測試才不必啟動 Chrome
    const chromeManager = get(opt, 'chromeManager', null) || new ChromeManager()

    // ── Hapi 伺服器 ──────────────────────────────────────────

    // 統一 Joi 失敗響應，符合 { ok, error, retry } 契約
    const validationFailAction = (req, h, err) => h.response({
        ok: false,
        error: err.message,
        code: 'VALIDATION',
        retry: 'never',
    }).code(400).takeover()

    const server = Hapi.server({
        port,
        host: sec.host,
        // 來源位址於請求建立時即取下：Hapi 21.4.13 起 Host 格式不合者在所有 onRequest 擴充之前即被擋下（本套件之 auditIp 擴充執行不到），
        // 該類請求之操作紀錄仍須記得來源位址（客戶端中途斷線後 socket 位址即不可得）
        info: { remote: true },
        routes: {
            cors: sec.cors, // 預設 false（不輸出任何 CORS 標頭）；僅 allowedOrigins 非空時啟用白名單
            payload: { maxBytes: 10 * 1024 * 1024 },
            validate: { failAction: validationFailAction },
        },
    })

    // 預設拒絕：所有已註冊路由皆須 token（免 token 者須顯式標 options.app.public）；
    // Host／Origin 檢查涵蓋一切請求。Hapi 內建之 notFound 與 CORS 預檢特殊路由不經 onPreAuth（只回 404／CORS 標頭，不執行 handler）
    // 操作紀錄：onPreHandler（驗證之後）取不含機敏內容之參數摘要；response 事件（涵蓋被閘門攔下之請求）寫一行 JSONL。
    // 紀錄器內任何失敗都不丟出（不得影響請求）
    // redact：目前的 token 全文，寫檔前自整行清除（不論它經由哪個載體進到紀錄項）
    const audit = sec.audit.enabled ? createAuditLogger({ ...sec.audit, redact: [sec.token] }) : null
    if (audit) {
        // 來源位址須在請求一開始就取下（須先於閘門之 onRequest 註冊，否則被閘門接管之請求不會執行到）：客戶端中途斷線後 socket 位址即不可得
        server.ext('onRequest', (request, h) => {
            try {
                request.app.auditIp = request.info.remoteAddress
            }
            catch {}
            return h.continue
        })
    }

    // 預設拒絕：所有已註冊路由皆須 token（免 token 者須顯式標 options.app.public）；
    // Host／Origin 檢查涵蓋一切請求。Hapi 內建之 notFound 與 CORS 預檢特殊路由不經 onPreAuth（只回 404／CORS 標頭，不執行 handler）
    server.ext('onRequest', gate.onRequest)
    server.ext('onPreAuth', gate.onPreAuth)
    // Hapi 21.4.13 起先於 onRequest 擋下格式不合之 Host（400）：於回應階段改為本套件之 403 FORBIDDEN_HOST（契約不變）
    server.ext('onPreResponse', gate.onPreResponse)

    if (audit) {
        server.ext('onPreHandler', (request, h) => {
            try {
                request.app.auditParams = summarizeParams(request.method, request.route.path, request.payload)
            }
            catch {}
            return h.continue
        })
        server.events.on('response', (request) => audit.record(request))
    }

    const validate = (payload) => ({ payload, failAction: validationFailAction })

    // ─── Chrome 生命週期路由 ────────────────────────────────

    server.route({
        method: 'POST',
        path: '/chrome/open',
        options: { validate: validate(S.schemaChromeOpen) },
        handler: lifecycleRoute('chrome/open', async (p) => {
            const r = await chromeManager.open({
                url: p.url,
                mode: p.mode,
                window: p.window,
                viewport: p.viewport,
                userDataDir: p.userData || fdUserData,
                opt: p.opt || {}, // opt 含 headless（預設 true）/ disableGpu / disableSandbox / deviceScaleFactor，透傳給 launch
            })
            return { ok: true, ...r }
        }),
    })

    server.route({
        method: 'GET',
        path: '/chrome',
        handler: () => chromeManager.snapshot(),
    })

    server.route({
        method: 'DELETE',
        path: '/chrome',
        handler: lifecycleRoute('chrome/delete', async () => {
            const r = await chromeManager.close()
            return { ok: true, ...r }
        }),
    })

    // ─── Chrome 頁面操作 ────────────────────────────────────

    server.route({
        method: 'POST',
        path: '/chrome/screenshot',
        handler: chromeRoute('chrome/screenshot', chromeManager, async (inst) => {
            const buf = await inst.page.screenshot({ fullPage: false, timeout: 5000 })
            return { ok: true, image: buf.toString('base64'), format: 'png' }
        }),
    })

    server.route({
        method: 'POST',
        path: '/chrome/navigate',
        options: { validate: validate(S.schemaChromeNavigate) },
        handler: chromeRoute('chrome/navigate', chromeManager, async (inst, p) => {
            // goto 失敗直接 throw 給 chromeRoute → errResponse 統一處理（含 retry hint）
            await inst.page.goto(p.url, { waitUntil: 'commit', timeout: 15000 })
            return { ok: true, url: inst.page.url() }
        }),
    })

    server.route({
        method: 'POST',
        path: '/chrome/evaluate',
        // app.feature='evaluate'：高權限端點（任意 JS 執行），預設關閉，由閘門於驗證 token 後、payload 解析前擋下（403）
        options: { validate: validate(S.schemaChromeEvaluate), app: { feature: 'evaluate' } },
        handler: chromeRoute('chrome/evaluate', chromeManager, async (inst, p) => {
            // timeout 與 script 錯誤都 throw 出去給 chromeRoute → errResponse 統一分類
            // 逾時經 wsemi pmTimeout（5 秒）：Error 訊息為 `evaluate timeout[5000ms]`、code 為 'TIMEOUT'，被 errClassify 歸為 retry: 'after_1s'；
            // page.evaluate 先完成即清除計時器。頁內腳本無法取消，逾時後仍可能在頁內續跑（與修前相同）
            const result = await pmTimeout(Promise.resolve(inst.page.evaluate(p.script)), 5000, { label: 'evaluate' })
            return { ok: true, result }
        }),
    })

    // ─── Chrome 頁面級輸入 ──────────────────────────────────

    const PAGE_BTN = { 1: 'left', 2: 'middle', 3: 'right' }

    server.route({
        method: 'POST',
        path: '/chrome/mouse/click',
        options: { validate: validate(S.schemaChromeMouseClick) },
        handler: chromeRoute('chrome/mouse/click', chromeManager, async (inst, p) => {
            await inst.page.mouse.click(p.x, p.y, { button: PAGE_BTN[p.button] })
            return { ok: true }
        }),
    })

    server.route({
        method: 'POST',
        path: '/chrome/mouse/dblclick',
        options: { validate: validate(S.schemaChromeMouseDblClick) },
        handler: chromeRoute('chrome/mouse/dblclick', chromeManager, async (inst, p) => {
            await inst.page.mouse.dblclick(p.x, p.y)
            return { ok: true }
        }),
    })

    server.route({
        method: 'POST',
        path: '/chrome/mouse/drag',
        options: { validate: validate(S.schemaChromeMouseDrag) },
        handler: chromeRoute('chrome/mouse/drag', chromeManager, async (inst, p) => {
            const btn = PAGE_BTN[p.button]
            await inst.page.mouse.move(p.fromX, p.fromY)
            await inst.page.mouse.down({ button: btn })
            await inst.page.mouse.move(p.toX, p.toY)
            await inst.page.mouse.up({ button: btn })
            return { ok: true }
        }),
    })

    server.route({
        method: 'POST',
        path: '/chrome/mouse/scroll',
        options: { validate: validate(S.schemaChromeMouseScroll) },
        handler: chromeRoute('chrome/mouse/scroll', chromeManager, async (inst, p) => {
            const step = 100
            const deltas = {
                up: [0, -step * p.amount],
                down: [0, step * p.amount],
                left: [-step * p.amount, 0],
                right: [step * p.amount, 0],
            }
            const [dx, dy] = deltas[p.direction]
            await inst.page.mouse.move(p.x, p.y)
            await inst.page.mouse.wheel(dx, dy)
            return { ok: true }
        }),
    })

    server.route({
        method: 'POST',
        path: '/chrome/keyboard/key',
        options: { validate: validate(S.schemaChromeKeyboardKey) },
        handler: chromeRoute('chrome/keyboard/key', chromeManager, async (inst, p) => {
            await inst.page.keyboard.press(p.keys)
            return { ok: true }
        }),
    })

    server.route({
        method: 'POST',
        path: '/chrome/keyboard/type',
        options: { validate: validate(S.schemaChromeKeyboardType) },
        handler: chromeRoute('chrome/keyboard/type', chromeManager, async (inst, p) => {
            await inst.page.keyboard.type(p.text)
            return { ok: true }
        }),
    })

    // ─── 系統級控制 ─────────────────────────────────────────

    server.route({
        method: 'POST',
        path: '/screenshot',
        options: { validate: validate(S.schemaSystemScreenshot), app: SYSTEM_APP },
        handler: systemRoute('screenshot', async (p) => {
            const image = await backend.screenshot(p.region || null)
            return { ok: true, image, format: 'png' }
        }),
    })

    server.route({
        method: 'POST',
        path: '/mouse/click',
        options: { validate: validate(S.schemaSystemMouseClick), app: SYSTEM_APP },
        handler: systemRoute('mouse/click', async (p) => {
            await backend.mouseClick(p.x, p.y, p.button)
            return { ok: true }
        }),
    })

    server.route({
        method: 'POST',
        path: '/mouse/dblclick',
        options: { validate: validate(S.schemaSystemMouseDblClick), app: SYSTEM_APP },
        handler: systemRoute('mouse/dblclick', async (p) => {
            await backend.mouseDblClick(p.x, p.y)
            return { ok: true }
        }),
    })

    server.route({
        method: 'POST',
        path: '/mouse/drag',
        options: { validate: validate(S.schemaSystemMouseDrag), app: SYSTEM_APP },
        handler: systemRoute('mouse/drag', async (p) => {
            await backend.mouseDrag(p.fromX, p.fromY, p.toX, p.toY, p.button)
            return { ok: true }
        }),
    })

    server.route({
        method: 'POST',
        path: '/mouse/scroll',
        options: { validate: validate(S.schemaSystemMouseScroll), app: SYSTEM_APP },
        handler: systemRoute('mouse/scroll', async (p) => {
            await backend.mouseScroll(p.x, p.y, p.direction, p.amount)
            return { ok: true }
        }),
    })

    server.route({
        method: 'POST',
        path: '/keyboard/key',
        options: { validate: validate(S.schemaSystemKeyboardKey), app: SYSTEM_APP },
        handler: systemRoute('keyboard/key', async (p) => {
            await backend.keyboardKey(normalizeKey(p.keys))
            return { ok: true }
        }),
    })

    server.route({
        method: 'POST',
        path: '/keyboard/type',
        options: { validate: validate(S.schemaSystemKeyboardType), app: SYSTEM_APP },
        handler: systemRoute('keyboard/type', async (p) => {
            await backend.keyboardType(p.text)
            return { ok: true }
        }),
    })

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

    // 唯一免 token 之路由（app.public）；仍受 Host／Origin 檢查
    server.route({
        method: 'GET',
        path: '/health',
        options: { app: { public: true } },
        handler: async () => {
            const memory = await getHealthMemory().catch(() => null)
            return {
                status: 'ok',
                platform: process.platform,
                chrome: chromeManager.snapshot().state,
                uptime: process.uptime(),
                memory,
            }
        },
    })

    await server.start()

    // 自動產生之 token 須在 server 啟動成功（確認 port 無他人占用）後才寫檔，
    // 否則第二個實例因 port 衝突而啟動失敗時，會把執行中實例所用之 token 檔覆寫掉
    if (sec.persist) {
        try {
            persistToken(sec.tokenFile, sec.token, { replace: sec.persistReplace })
        }
        catch (err) {
            // 沒有人讀得到 token 的伺服器等於無法使用：停掉並拒絕啟動
            await server.stop({ timeout: 3000 }).catch(() => {})
            const why = err && err.code === 'EEXIST'
                ? 'the file was created by another process while this one was starting (give each instance its own tokenFile, or restart to read it)'
                : errText(err)
            throw genErr('SCREENCTL_CONFIG', `refusing to start: cannot write generated token to "${sec.tokenFile}": ${why}. Set option "tokenFile" / env SCREENCTL_TOKEN_FILE to a writable path, or provide a token.`)
        }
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
    }
    console.log(`running at ${server.info.uri} (platform=${process.platform})`)
    const { info, warn } = describeSecurity(sec)
    for (const line of info) console.log(line)
    for (const line of warn) console.warn(line)

    // ─── Graceful shutdown ──────────────────────────────────
    //
    // 順序設計：
    //   1. chromeManager.shutdown() 先：拒新 enqueue + 排空既有 + 關 chromium
    //      （若直接 server.stop 先，正在 launch 的 chromium 會變孤兒）
    //   2. server.stop() 後：拒新 HTTP 連線 + 等 in-flight 完成
    //   3. 整體有 60s 硬上限（須 ≥ chromeManager 內 launch timeout 20s + cleanup grace 30s = 50s），
    //      超時直接 exit(1)，由 OS 回收 chromium

    let shuttingDown = false
    async function gracefulShutdown(signal) {
        if (shuttingDown) return
        shuttingDown = true
        console.log(`[${signal}] shutting down...`)

        const hardKillTimer = setTimeout(() => {
            console.error('[shutdown] hard timeout 60s, force exit')
            process.exit(1)
        }, 60000)
        hardKillTimer.unref()

        try {
            await chromeManager.shutdown()
        }
        catch (err) {
            console.error('[shutdown] chromeManager.shutdown failed:', errText(err))
        }
        try {
            await server.stop({ timeout: 10000 })
        }
        catch (err) {
            console.error('[shutdown] server.stop failed:', errText(err))
        }
        clearTimeout(hardKillTimer)
        process.exit(0)
    }
    process.once('SIGTERM', () => gracefulShutdown('SIGTERM'))
    process.once('SIGINT', () => gracefulShutdown('SIGINT'))

    server.gracefulShutdown = () => gracefulShutdown('manual')

    return server
}


// 只用預設匯出:入口一旦另有具名匯出,rollup 建出之 UMD 即改為 `{ default, … }` 物件,
// `require('w-screenctl')` 與純 Node 之 `import WScreenctl from 'w-screenctl'` 皆拿不到函式
export default WScreenctl
