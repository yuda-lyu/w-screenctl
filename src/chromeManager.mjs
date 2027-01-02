import { mkdirSync } from 'fs'
import wpw from 'w-playwright'
import chkPath from 'wsemi/src/chkPath.mjs'
import fsGetAbsPath from 'wsemi/src/fsGetAbsPath.mjs'
import genErr from 'wsemi/src/genErr.mjs'
import pmTimeout from 'wsemi/src/pmTimeout.mjs'
import pmKeyMutex from 'wsemi/src/pmKeyMutex.mjs'
import getDiag from 'wsemi/src/getDiag.mjs'
import failInfo from './util/failInfo.mjs'


/**
 * Chrome 生命週期管理器
 *
 * 設計原則：state 由 Playwright 的 context.isClosed() 衍生，不自製 state machine。
 * caller 看 snapshot 拿 'open' / 'closed' 兩態；操作 API 只在 open 狀態可用，否則拋
 * chromeState-tagged Error，由 failInfo 歸為 CHROME_NOT_OPEN。
 *
 * lifecycle 操作（open / close / shutdown）走同一把鎖（wsemi pmKeyMutex，單一固定 key）序列化，避免並發 race。
 *
 * 逾時一律經 wsemi pmTimeout：逾時之 Error 訊息為 `<label> timeout[<N>ms]`、帶 code 為 'TIMEOUT'（呼叫端以 code 判定，不比對訊息文字）；
 * 被包之 promise 先完成即清除計時器（不留空等之計時器）。
 *
 * 啟動一律經自有套件 w-playwright（`wpw.launchChromiumPersistent`），本套件不直接依賴 playwright／playwright-core：
 * w-playwright 於命令列恰給一個 `--disable-features`（Playwright 預設＋守門功能 AutofillAiWalletPrivatePasses＋本套件之 Translate），
 * 避免 Windows 上 Chrome 153 起每啟動一次即以錯誤密碼替目前使用者呼叫一次 LogonUser（10 分鐘內 10 次即鎖定帳號）。
 * 啟動失敗之錯誤為 w-playwright 之固定詞彙（帶 code，如 E_LAUNCH、E_LAUNCH_TIMEOUT、E_ENV、E_LOGON_GUARD），不含 Playwright 原訊息。
 *
 * 關閉只在確定 Chrome 已關完時才算成功：失敗或尚未關完者拋 code 為 E_CLOSE_FAILED 之錯誤（failInfo 歸為 CLOSE_FAILED），再次關閉則繼續等同一次。
 *
 * 會送給請求端之 `gotoError`、`lastError` 一律為 failInfo 之固定文字；原文只進伺服端紀錄（wsemi getDiag：logDetail 為 true 才輸出至主控台，給了 funLog 者交給它）。
 */

const TIMEOUT_LAUNCH = 20000
const TIMEOUT_GOTO = 15000
const TIMEOUT_NEW_PAGE = 5000
const TIMEOUT_CLOSE_GRACEFUL = 5000
const TIMEOUT_CLEANUP_GRACE = 30000
const TIMEOUT_SHUTDOWN_LEFT = 45000 // 停止時再等先前尚未關完者，至多等到停止開始後 45 秒：加上其後停止伺服器之 10 秒，仍在一個實例收尾之 60 秒內
const LIFECYCLE_KEY = 'chrome-lifecycle' // pmKeyMutex 之分組識別字串：全部 lifecycle 操作共用同一個 key＝循序執行

// 清理寬限：等底層真結束（避免鎖釋放後撞 SingletonLock），最多等 ms 毫秒；逾時不算錯誤（交由 OS 回收），
// 底層先結束即清除計時器。不拋錯；回傳是否順利結束（逾時與 reject 皆為 false）
async function waitCleanupGrace(p, ms = TIMEOUT_CLEANUP_GRACE) {
    try {
        await pmTimeout(Promise.resolve(p), ms, { label: 'cleanup grace' })
        return true
    }
    catch {
        return false
    }
}

// 全部都有結果後才定案；有任一個失敗者以其原因拒絕
async function waitAllClosed(ps) {
    const rs = await Promise.allSettled(ps)
    const r = rs.find((v) => v.status === 'rejected')
    if (r) throw r.reason
}

class ChromeManager {

    constructor({ logDetail, funLog } = {}) {
        this._diag = getDiag({ logDetail, funLog }, { safeKeys: ['reason'] })
        this.context = null
        this.createdAt = null
        this.lastError = null
        this.shuttingDown = false
        this.closing = false // 本層正在關閉（close、replace、shutdown）：其間之 'close' 事件不是異常結束
        this.closeP = null // 尚未確定關完之關閉（Playwright 之 context 只能關一次，再呼叫 close() 立即返回而不代表已關完，故留下原本之 promise）；null 為沒有
        this._opMutex = pmKeyMutex()
    }

    isOpen() {
        return this.context !== null && !this.context.isClosed()
    }

    snapshot() {
        if (this.isOpen()) {
            try {
                return {
                    state: 'open',
                    url: this.context.pages()[0]?.url() || '',
                    createdAt: this.createdAt,
                    driver: 'playwright',
                }
            }
            catch {
                // page.url() 拋 → 視為 closed
            }
        }
        const r = { state: 'closed' }
        if (this.lastError) r.lastError = this.lastError
        r.driver = 'playwright'
        return r
    }

    // 業務 handler 用：取 page；非 open 拋帶標籤錯誤
    async withPage(fn) {
        if (!this.isOpen()) {
            const err = new Error('chrome closed')
            err.chromeState = 'closed'
            throw err
        }
        return fn({ page: await this._getPage(this.context) })
    }

    async open(opts = {}) {
        this._assertNotShuttingDown()
        // 相對路徑於呼叫當下定案（UDD-03）：排隊期間行程之工作目錄可能切換；無效者 fsGetAbsPath 原樣交回，仍於啟動前拒收
        const userDataDir = fsGetAbsPath(opts.userDataDir)
        return this._enqueue(async () => {
            this._assertNotShuttingDown() // 排隊期間可能已開始關閉
            const mode = opts.mode

            // 已 open 且非 replace：reuse；caller 給不同 url 自動 navigate
            if (this.isOpen() && mode !== 'replace') {
                const page = await this._getPage(this.context)
                const isSameUrl = !opts.url || opts.url === page.url()
                const r = await this._goto(page, isSameUrl ? '' : opts.url, 'reuse-navigate')
                return { state: 'open', url: page.url(), reused: true, ...r }
            }

            // 至此確定要啟動：先驗並建立 user data 夾，無效或建不出即拋固定訊息，不動使用中之 Chrome（replace 不得先關舊的才發現夾不能用）；
            // 上面之沿用路徑不使用此夾，故不檢查
            const dir = this._prepUserDataDir(userDataDir)

            if (this.isOpen() && mode === 'replace') {
                await this._closeInternal()
                this._assertNotShuttingDown() // 關閉舊者期間可能已開始關閉
            }
            this._dropContext() // 非 open（含 isClosed 已 true 的殘骸 context）→ 清掉 reference 後重開

            return this._launch(opts, dir)
        })
    }

    // closed：這次是否關掉了一個開著之 Chrome。Chrome 已自行結束者為 false，並保留 lastError（下一次成功開啟才清除）
    // 關閉失敗或於清理寬限內未關完者拋 E_CLOSE_FAILED；之後再呼叫即繼續等同一次關閉，直到確定關完或再次成功開啟
    async close() {
        return this._enqueue(async () => {
            if (!this.isOpen() && !this.closeP) {
                this._dropContext()
                return { closed: false, reason: 'closed' }
            }
            if (!await this._closeInternal()) throw genErr('E_CLOSE_FAILED', 'failed to close chrome')
            return { closed: true }
        })
    }

    // 關閉使用中之 Chrome；沒有使用中者而先前之關閉尚未確定關完時，再等同一次關閉。關閉失敗或等不到者只警告，照常完成
    async shutdown() {
        this.shuttingDown = true
        const t0 = performance.now() // 不隨系統時鐘調整
        return this._enqueue(async () => {
            if (this.isOpen()) await this._closeInternal()
            else if (this.closeP) await this._closeInternal(TIMEOUT_SHUTDOWN_LEFT - (performance.now() - t0)) // 排隊期間已用去者扣除
            this._dropContext()
            return { shutdown: true }
        })
    }

    // ── 內部 ─────────────────────────────────────────────

    // 關閉已開始即不再啟動 Chrome（入口、輪到執行時、關閉舊者之後各查一次，錯誤相同）
    _assertNotShuttingDown() {
        if (!this.shuttingDown) return
        const err = new Error('shutdown_in_progress')
        err.chromeState = 'closed'
        throw err
    }

    // 清掉已結束之 context 之參照（不動 lastError）
    _dropContext() {
        this.context = null
        this.createdAt = null
    }

    // 生命週期操作之序列化（先進先出；前一個失敗不影響後一個；各自拿到自己之結果或錯誤）：包 wsemi pmKeyMutex
    _enqueue(fn) {
        return this._opMutex(LIFECYCLE_KEY, fn)
    }

    // 驗證並建立 user data 夾，回傳交給 w-playwright 之絕對路徑（已由 open() 於呼叫當下以 fsGetAbsPath 定案：
    // 絕對路徑原字串照交，不做字面正規化，含 `..` 與符號連結之語意不變）
    _prepUserDataDir(dir) {
        const msg = chkPath(dir, 'userDataDir', { nonBlank: true })
        if (msg !== '') throw new Error(msg)
        try {
            mkdirSync(dir, { recursive: true })
        }
        catch (err) {
            // Node 原生訊息含絕對路徑，會經 HTTP 回應與 console 外流：改固定訊息，只留原錯誤碼（EEXIST、ENOTDIR、EACCES…）於 code
            throw genErr(err.code, 'cannot create user data folder')
        }
        return dir
    }

    // dir：_prepUserDataDir() 已驗證並建立之絕對路徑
    async _launch(opts, dir) {
        const { url, window, viewport, opt = {} } = opts

        const headless = opt.headless !== false
        const disableGpu = opt.disableGpu === true
        const disableSandbox = opt.disableSandbox === true
        const hasPos = window && Number.isFinite(window.x) && Number.isFinite(window.y)
        const hasSize = window && Number.isFinite(window.width) && Number.isFinite(window.height)
        const hasViewport = viewport && viewport.width && viewport.height
        const deviceScaleFactor = opt.deviceScaleFactor

        const args = [
            '--disable-dev-shm-usage',
            '--disable-infobars',
            '--test-type',
            '--hide-crash-restore-bubble',
            '--disable-notifications',
            '--disable-features=Translate', // 由 w-playwright 併入其唯一之一串（不再使 Playwright 之預設停用清單失效）
            '--lang=zh-TW',
        ]
        if (disableSandbox) args.push('--no-sandbox')
        if (disableGpu) args.push('--disable-gpu')
        if (Number.isFinite(deviceScaleFactor)) args.push(`--force-device-scale-factor=${deviceScaleFactor}`)

        if (hasPos) args.push(`--window-position=${window.x},${window.y}`)
        if (hasSize) args.push(`--window-size=${window.width},${window.height}`)
        if (!hasPos && !hasSize) args.push('--start-maximized')

        let _viewport = null
        if (hasViewport) {
            _viewport = { width: viewport.width, height: viewport.height }
        }

        const ctxOpts = {
            channel: 'chrome',
            headless,
            ignoreDefaultArgs: ['--enable-automation'],
            args,
            viewport: _viewport,
            locale: 'zh-TW',
        }
        if (hasViewport && Number.isFinite(deviceScaleFactor)) ctxOpts.deviceScaleFactor = deviceScaleFactor

        // launch 不能 cancel；race 輸了要等底層真結束才釋放生命週期鎖，避免 retry 撞 SingletonLock
        // 經 w-playwright 啟動（唯一啟動點）：合併守門參數、檢查環境與 playwright-core 版本，登入守門開啟時先讀錯誤密碼次數
        const launchP = wpw.launchChromiumPersistent(dir, ctxOpts)
        let context
        try {
            context = await this._withDeadline(launchP, TIMEOUT_LAUNCH, 'launchPersistentContext')
        }
        catch (err) {
            this.lastError = failInfo(err).error
            // 本層之啟動逾時（pmTimeout 之 code 為 'TIMEOUT'）才走晚到 context 之清理；
            // w-playwright 自己之啟動失敗（固定詞彙，code 為 E_LAUNCH、E_LAUNCH_TIMEOUT 等）launchP 已 reject，無 context 可關
            if (err && err.code === 'TIMEOUT') {
                const cleanup = launchP.then((ctx) => ctx.close(), () => {})
                if (!await waitCleanupGrace(cleanup)) {
                    // 晚到之 Chrome 未確定關完：留給之後之 close() 繼續等（replace 時前一個亦可能未關完或已失敗，兩者都有結果才定案）
                    this.closeP = waitAllClosed([this.closeP, cleanup])
                    this.closeP.catch(() => {}) // 之後沒有人等者，不成為未處理之拒絕
                }
            }
            throw err
        }

        // 異常死亡偵測：caller 沒主動 close 就轉 closed，記下 reason
        context.once('close', () => {
            // 只在我們仍持有此 context 且非主動 close 時記錯（'close' 事件可能早於 close() 之完成）
            if (this.context === context && !this.closing && !this.shuttingDown) {
                this.lastError = this.lastError || 'context closed unexpectedly'
            }
        })

        this.context = context
        this.createdAt = new Date().toISOString()
        this.lastError = null
        this.closeP = null // 前一次關閉之結果不再有意義

        const page = await this._getPage(context)
        const r = await this._goto(page, url, 'page.goto')
        return { state: 'open', url: page.url(), reused: false, ...r }
    }

    // 取第一個分頁；caller 可能用 evaluate 關掉 default page，故沒有時補開一個
    async _getPage(context) {
        return context.pages()[0] || await this._withDeadline(context.newPage(), TIMEOUT_NEW_PAGE, 'context.newPage')
    }

    // 開啟時之導頁：失敗不算開啟失敗（Chrome 已開啟），結果由 gotoOk、gotoError 告知；沒有網址則不導頁
    async _goto(page, url, label) {
        if (!url) return { gotoOk: true, gotoError: null }
        try {
            await this._withDeadline(page.goto(url, { waitUntil: 'commit', timeout: TIMEOUT_GOTO }), TIMEOUT_GOTO + 1000, label)
            return { gotoOk: true, gotoError: null }
        }
        catch (err) {
            const { error } = failInfo(err)
            this._diag('[w-screenctl] goto failed', { reason: error }, () => err, 'error')
            return { gotoOk: false, gotoError: error }
        }
    }

    // 關閉使用中之 context，或繼續等前一次尚未確定關完者；不拋錯，回傳是否確定已關完
    // msMax：至多等多久（毫秒），不給者為關閉之 5 秒加清理寬限之 30 秒；更長者仍以此為限，0 以下者只看是否已有結果
    async _closeInternal(msMax = TIMEOUT_CLOSE_GRACEFUL + TIMEOUT_CLEANUP_GRACE) {
        const ctx = this.context
        const msClose = Math.max(0, Math.min(TIMEOUT_CLOSE_GRACEFUL, Math.floor(msMax)))
        const msGrace = Math.max(0, Math.min(TIMEOUT_CLEANUP_GRACE, Math.floor(msMax) - msClose))
        this.closing = true
        if (!this.closeP) this.closeP = (async () => ctx.close())() // 同步拋錯者與非同步拒絕同一處置
        let isClosed = true
        try {
            await this._withDeadline(this.closeP, msClose, 'context.close')
        }
        catch (err) {
            const { error } = failInfo(err)
            this._diag('[w-screenctl] context.close failed; chromium may leak', { reason: error }, () => err, 'error')
            this.lastError = `close_failed: ${error}`
            // race 輸了等底層真關完（或 30s grace），避免生命週期鎖釋放後撞 SingletonLock
            isClosed = await waitCleanupGrace(this.closeP, msGrace)
        }
        this.closing = false
        this._dropContext()
        if (isClosed) {
            this.closeP = null
            this.lastError = null
        }
        return isClosed
    }

    // 逾時包裝：包 wsemi pmTimeout（pm 須為 Promise，故以 Promise.resolve 包一層；逾時之 Error 帶 code 為 'TIMEOUT'、訊息為 `<label> timeout[<ms>ms]`）
    _withDeadline(promise, ms, label) {
        return pmTimeout(Promise.resolve(promise), ms, { label })
    }

}

export default ChromeManager
