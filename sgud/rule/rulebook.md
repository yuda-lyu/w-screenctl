# 規則帳本

本檔為套件設計與開發階段之規則帳本(藍圖),為要求程式碼須長成什麼樣,或由規格產出之測試(項目/說明/流程)有哪些,包含軸、單一擁有者、已知限制、破壞性變更紀錄,以及對應是哪些測試檔案或指令等,由agent自行編列、擴充與維護.當前已做到哪些記於`sgud/state/state.md`.過長時依類型拆為`rulebook_<類型>.md`,本檔只留索引.

`src/plugin/` 為在瀏覽器內執行之外掛,不能使用 Node 之模組與 wsemi;各分冊以共用函式取代自寫者之規則(CFG-xx、ERR-01、TMO-01 等)不適用於該資料夾,其盤點指令以 `':!src/plugin'` 排除,規則另見 `rulebook_plugin.md`.

| 分檔 | 內容 | 條號 |
|---|---|---|
| `rulebook_plugin.md` | 外掛驅動:連線端點、協定、配對、授權、中斷與續行、頁面操作、匯出與權限、只在容器內執行之實測 | PLG-01～PLG-12 |
| `rulebook_server.md` | 請求之關卡與權限表、失敗之分類與回覆、名額、時限與補做放開、相關選項 | GATE-01、GATE-02、FAIL-01、LANE-01、LIMIT-01、OPT-01 |
| `rulebook_security.md` | 監聽位址、權杖、Origin 與 Host 檢查、高權限端點開關、設定值驗證 | SEC-01～SEC-16 |
| `rulebook_audit.md` | 操作紀錄之內容、輪替與權限,系統級操作之開關,啟動輸出 | AUD-01～AUD-10 |
| `rulebook_timer.md` | 計時器相關之測試規則、負載試驗 | TM-01～TM-08 |
| `rulebook_browser.md` | Chromium 系瀏覽器之啟動,會起瀏覽器之測試 | PW-01～PW-07 |
| `rulebook_common.md` | 套件匯出形狀;以 wsemi 共用函式取代自寫者:埠、資料夾、設定值、停止訊號、Chrome 之關閉、錯誤訊息、鍵名、Linux 後端、逾時 | EXP-01、PRT-01、UDD-01、UDD-02、UDD-03、CFG-01～CFG-04、SIG-01、CHR-01、ERR-01、KEY-01、KEY-02、BKL-01～BKL-04、HLT-01、TMO-01、LCK-01 |

## 二、改動範圍 → 測試檔對照表

| 改動 | 必跑 |
|---|---|
| `src/WScreenctl.mjs` 之匯出、`toolg/gDistRollup.mjs`、`package.json` 之 `main` | `unit-exports`(改入口後先重建 `dist`) |
| `src/auditLog.mjs`、操作紀錄／`enableSystem` 之設定與閘門 | `unit-audit`、`unit-auditRotate`(輪替、權限)、`api-audit`、`api-security-g`、`unit-security`、`api-security`、`api-permissions`、`api-failures` |
| `src/security.mjs`、`src/genGate.mjs`、`src/WScreenctl.mjs` 之接線與路由宣告、`g.mjs` | `unit-security`、`api-security`、`api-security-g`、`unit-audit`、`api-audit`、`api-permissions`、`api-failures`、`bootRoutes`(路由數) |
| `src/routeFactory.mjs`、`src/schemas.mjs`、`src/util/*` | 對應 unit(`routeFactory`、`unit-failInfo`、`unit-genLane`、`unit-splitKeys`、`keyAlias`、`chromeRss`)+ `api-failures`、`api-lanes`、`api-security`(確認 400 VALIDATION 判斷仍成立);改 `errText`／`failInfo` 加 `api-shutdown`、`unit-audit`、`unit-security`;改 `exitAll` 加 `unit-exitAll`、`api-shutdown`、`api-lanes`;改 `keyAlias`／系統級鍵名之驗證加 `unit-audit`、`unit-bkWin`、`unit-bkLinux`、`api-bkLinux` |
| `src/chromeManager.mjs`、`src/backend/*` | `chromeManager`、`unit-chromeClose`、`chromeRss`、`unit-bkWin`、`unit-chromeLaunch`、`api-chromeLaunch`(PW-04 真啟動 headless shell 一次)、`api-failures`、`api-lanes`;改 `src/backend/bkLinux.mjs` 加 `unit-bkLinux`、`api-bkLinux`(假 xdotool,見 `test/tools/fakeBin.mjs`);有頭/真 Chrome 流程另見 `momo.e2e.test.mjs`(預設略過) |
| `WScreenctl.mjs` 之埠號解析、`security.mjs` 之 `resolvePort`／`parseIntInRange`、`g.mjs` 之說明 | `unit-port`、`api-port`、`unit-audit`(`resolveSecurity` 之 SC2 案)、`unit-security`、`api-security-g` |
| user data 夾:`security.mjs` 之 `resolveUserData`、`schemas.mjs` 之 `sUserData`、`chromeManager.mjs` 之 `open()` 檢查與建夾 | `unit-userData`、`unit-userDataCwd`、`api-userData`、`unit-chromeLaunch`、`api-chromeLaunch`、`chromeManager` |
| `WScreenctl.mjs` 之 `/health`、evaluate 逾時、shutdown、名額之停止與重新開放 | `api-health`、`api-evaluate`、`api-shutdown`、`unit-exitAll`、`api-failures`、`api-lanes`、`bootRoutes` |
| 外掛驅動之伺服器端:`src/pluginLink.mjs`、`src/pluginManager.mjs`、`src/util/{pluginPage,keyLayout,macCommands,parseEvalValue}.mjs` | `unit-pluginManager`、`unit-pluginPage`、`api-plugin`;改鍵盤、滑鼠、evaluate 之展開與還原者另於容器跑對拍 `test/tools/pluginParity.mjs`(PLG-12) |
| 外掛本身:`src/plugin/core/`、`src/plugin/chromium/` | `unit-pluginProtocol`、`unit-pluginControl`、`unit-pluginDriver`、`unit-pluginExport`、`api-plugin`;另於容器跑 `e2e-plugin`,改 `driver.js` 加 `pluginParity`、`pluginScale`、`pluginStates`,改彈出頁加 `pluginPopup`(逐張看圖)(PLG-12) |
| `src/exportPlugin.mjs`、`g.mjs` 之匯出旗標、`toolg/gDistRollup.mjs` 之清單 | `unit-pluginExport`、`unit-exports` |
| `security.mjs` 之 `resolveDriver`、`resolvePluginToken` | `api-plugin`(PLG-10)、`unit-security`、`api-security-g` |
| 新增／修改會啟動瀏覽器或對外連線之測試(含 `test/tools/launchGuard*.mjs`、`denyBrowser.mjs`) | 該測試檔 + `unit-denyBrowser` + PW-06 之實證指令;修前紅、逐條改回、變異檢查亦一律掛攔子行程之守門(PW-06 之 `launchGuard.mjs` 或同等者)才執行 |
| 升級 `w-playwright`(或改動啟動選項、`toolg/gDistRollup.mjs` 之 external) | `unit-chromeLaunch`、`api-chromeLaunch`、`chromeManager`、`unit-failInfo`(另依 FAIL-01 重查所依賴之文字)+ PW-01 盤點指令;真 Chrome 之 `momo.e2e` 由主控於守門監看下另排 |
| 升級 `@hapi/hapi`(或改動請求生命週期擴充點之註冊) | `unit-security`、`api-security`、`api-audit`、`api-security-g`、`api-permissions`、`api-failures`、`bootRoutes` + 其餘非瀏覽器測試(Hapi 在擴充點之前先行驗證〔SEC-14〕之類變動,只會在真 Hapi 的 api 測試現形) |
| 升級 `w-serv-gate` | `api-permissions`、`api-failures`、`api-security`、`api-security-g`、`api-audit`、`unit-audit`、`routeFactory`、`api-lanes`(固定文字、失敗種類、紀錄之形狀皆由它決定,見 `rulebook_server.md`) |
| 新增/修改路由 | `bootRoutes`(EXPECTED 表)+ `api-permissions` 之權限表 + `test/tools/opStubs.mjs` 之 `OPS`(名額、時限;`api-lanes` L3 逐條驗所屬之名額,且 `OPS` 與實際註冊之路由不一致即紅,T1 逐條驗時限;`api-failures` 逐條驗失敗之回覆,`/chrome/evaluate` 除外)與 `src/util/opLimits.mjs` + `api-security` R03(自動列舉全路由)+ `api-audit`(路由表須與摘要登錄表、案例表一致:新路由必須登錄摘要並補案例) |

`momo.e2e.test.mjs`:以 `opt.headless:false` 開有頭視窗並連外網;**預設略過**,只在 `WSCREENCTL_E2E_REAL=1` 時跑(PW-06).agent 不自行開啟,由主控或使用者於無人使用之桌面跑.
