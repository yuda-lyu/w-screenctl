# 規則帳本:HTTP 服務之關卡、失敗回覆、名額與時限

本檔為 `rulebook.md` 之分檔(2026-12-24 新增,gs1531);安全設定(SEC-xx)、操作紀錄(AUD-xx)等仍在主檔.欄位與判準詞同主檔.

**單一擁有者**:請求之驗證與失敗之回覆=w-serv-gate,由 `src/genGate.mjs` 建立;失敗之分類=`src/util/failInfo.mjs`;代碼之轉換=`src/util/failCode.mjs`;名額=`src/util/genLane.mjs`;時限=`src/util/opLimits.mjs`,計時與補做放開=`src/util/runLimited.mjs`;組合鍵之切段=`src/util/splitKeys.mjs`;操作路由之包裝=`src/routeFactory.mjs`;接線=`src/WScreenctl.mjs`.

**測試檔與指令**(系統後端與 Chrome 管理器皆為替身,不操作桌面、不起瀏覽器;埠見主檔之測試檔表):

```bash
node node_modules/mocha/bin/mocha.js --no-parallel test/api-permissions.test.mjs test/api-failures.test.mjs test/api-lanes.test.mjs test/unit-failInfo.test.mjs test/unit-genLane.test.mjs test/unit-splitKeys.test.mjs test/routeFactory.test.mjs --timeout 60000
```

| 規則 | 須長成什麼樣 | 盤點指令 | 站點全集與判準 | 測試 |
|---|---|---|---|---|
| GATE-01 請求一律經關卡 | 掛載次序 `gate.attach(server)`→`gate.route([…])`→`server.start()`;每條路由以 `gate.route` 註冊並宣告 `gate`,權限表見下.本套件不得自行檢查 Host、Origin、token,不得自行寫失敗之回應,不得以 `server.route` 註冊.對外只交出 `server.app.gate` 之 `route` 與 `table`,供自加路由者宣告其權限;沒有宣告者 403 `UNDECLARED`.外掛之連線端點(`GET /plugin`,只在外掛驅動註冊)之升級請求亦以 `server.inject` 經關卡判定 Host(PLG-01) | `git grep -n --untracked "server\.route(\|app\.denied\|app: {\|createGate\|checkBearer\|parseHostHeader\|hostVerdict\|errResponse\|errClassify\|res\.source" -- src`(1:`pluginLink.mjs` 之 `inject` 所帶 `app: { isUpgrade: true }`,不是失敗之回應);`git grep -n --untracked "createServGate(" -- src`(1);`git grep -n --untracked "genRoute('" -- src`(20;外掛之端點以 `genRoute('GET', PATH` 註冊,不在內:`git grep -n --untracked "genRoute(.GET., PATH" -- src`,1) | 20 條=已套;外掛驅動者另 1 條 | `api-permissions` P1～P7、`bootRoutes`、`api-security` |
| GATE-02 測試以實際路由對照權限表 | 權限表寫死於測試(不取自 `src`),與 `server.app.gate.table()` 全等,方法與路徑另以 `server.table()` 核對,故新增或改動路由而未同改測試者即紅.並逐條以沒有 token、錯 token、已有 token 而功能未開啟三種請求呼叫,斷言替身 0 次.綁非迴路位址之設定,以 `genGate(resolveSecurity(…))` 建關卡並掛在只聽 127.0.0.1 之 Hapi 上驗證,不實際對外監聽 | `git grep -n --untracked "gate\.table()" -- test`(2:P1、`api-plugin` 之 `/plugin`) | 20 條=已套 | `api-permissions` P1～P5、`bootRoutes` |
| FAIL-01 失敗之分類只在 `failInfo`,對外文字固定 | 操作失敗經 `failInfo(err)` 得 `{ code, status, retry, error }`,以 `gate.genFail` 拋出,由關卡回覆 `{ ok:false, error, code, retry }`.①**分類只看標記**(`code`、`name`、`chromeState`)**與文字之開頭**,不在全文搜尋關鍵字(網址、鍵名、頁面文字可能含 timeout、closed 字樣).②`error` 一律為固定文字(`FIXED_TEXTS`、本套件之逾時文字、`navigation failed: net::ERR_…`,其餘 `the operation failed`),不帶例外原文;唯一例外為 evaluate 腳本自己之錯誤(`isScriptError`).③例外原文只進伺服端紀錄,且須明示開啟(`logDetail` 或 `funLog`).④狀態碼:`CHROME_NOT_OPEN`、`BUSY`、`QUEUE_TIMEOUT`、`STOPPING` 503,`TIMEOUT` 504,`VALIDATION` 400,`CLOSE_FAILED`、`UNKNOWN` 500.本套件自己拋出之固定失敗(名額、關閉 Chrome、外掛之失敗 `E_PLUGIN_*`)依 `code` 查 `OWN_INFOS`,不經文字判定.⑤`GET /chrome` 之 `lastError`、`/chrome/open` 之 `gotoError` 同用 `failInfo` 之文字.⑥回覆與操作紀錄之代碼共用 `failCode` | `git grep -n --untracked "failInfo(" -- src`(7:定義 1、`routeFactory` 2、`chromeManager` 3、`pluginManager` 1);`git grep -n --untracked "failCode(" -- src`(4:定義 1、`genGate` 1、`auditLog` 2);`git grep -n --untracked "gate\.genFail(" -- src`(3:`routeFactory` 1、`WScreenctl.mjs` 之 Joi 驗證失敗 1 與 `/plugin` 之 426 1) | 站點=上列=已套 | `unit-failInfo`、`routeFactory`、`api-failures` F1～F9、`api-chromeLaunch` PW-03 |
| LANE-01 操作依名額執行 | 18 條操作路由(20 條扣除 `GET /health`、`GET /chrome`)各屬一類名額,類別見下表;五類互不影響,每個伺服器實例各一組.名額已滿者等候,先到先執行;等候數與等候時間有上限(選項 `maxQueue`、`queueTimeoutMs`),避免單一呼叫端占用整個服務.請求端離開即讓出位置且不執行;**停止之第一步即停止全部名額**(`stopLanes`):等候者立即得 503 `STOPPING`,執行中者照常做完;其後送來之操作於關閉 Chrome 期間亦得 503 `STOPPING`,伺服器停止接收連線之後(含直接呼叫 `server.stop()`)為連線被拒.站點兩處——`finish`(SIG-01)於 `chromeManager.shutdown()` 之前(關閉 Chrome 可達數十秒,其間不得再開始任何操作)、`onPreStop`(直接呼叫 `server.stop()` 者);停兩次與停一次相同.再次啟動時重新開放(`onPreStart`).停止程序之 `chromeManager.shutdown()` 不經名額,於呼叫當下即開始,不等執行中者.**不以 wsemi 之 `pmQueue`、`pmKeyMutex` 組成**:兩者不能限制等候數,也不能移除已離開之等候者 | `git grep -n --untracked "genLane(" -- src`(2:定義、`genOne`);`git grep -n --untracked "gen\(Page\)\?Op('" -- src`(18,第 2 個引數為名額);`git grep -n --untracked "stopLanes" -- src`(3:定義、`onPreStop`、`finish`) | 18 條=已套;`GET /health`、`GET /chrome` 只讀狀態=刻意不套 | `unit-genLane`、`api-lanes` L1～L13 與〈停止後再啟動〉;L3 逐條驗 18 條各自所屬之名額,並核對 `OPS` 與實際註冊之路由一致 |
| LIMIT-01 時限只在 `opLimits`,包在名額之內 | ①每個操作之時限寫於 `opLimits.of`,自開始執行起算,不含等候;路由名不在表內者啟動後第一次呼叫即失敗,故新增路由須同時登錄.②`runLimited` 包在 `lane.run` 之內:到期即回 504 並讓出名額.③到期只表示不再等待,已送出之動作無法收回;多步操作於每一步之前看 `step.isLate()`,到期後不做下一步.④會按住滑鼠鍵或鍵盤鍵者(`/chrome/mouse/drag`、`/chrome/keyboard/key`)於按下之前以 `step.setRelease` 登記放開;失敗或到期時補做一次,另有短時限(`opLimits.release`),**結束後才讓出名額並回覆**,否則下一個操作剛按下之鍵會被前一個之補做放開;補做自己之失敗不影響回覆.⑤組合鍵之補做依所送之 `keys` 切段(`splitKeys`,切法與 Playwright 相同),依序逐鍵放開,遇第一個失敗即停:只放開可能按下過之鍵,頁面不會收到沒有按下之鍵之 keyup;不固定送四個修飾鍵(漏一般鍵與 `ControlRight` 類,且多送未按下之鍵).⑥多步之補做於每一步之前看 `isOver()`:滿時限後名額已讓出,不得再送出任何動作 | `git grep -n --untracked "opLimits" -- src/routeFactory.mjs`(4:匯入 1、取用 1、說明 2;外掛驅動把同一份時限隨指令送出,見 PLG-04);`git grep -n --untracked "runLimited(" -- src`(2:定義、`routeFactory` 1);`git grep -n --untracked "step\.setRelease(" -- src/WScreenctl.mjs`(3:拖曳之登記與取消、組合鍵之登記);`git grep -n --untracked "splitKeys(" -- src`(3:定義、`WScreenctl.mjs` 1、`pluginPage.mjs` 1);`git grep -n --untracked "isOver()" -- src/WScreenctl.mjs`(1) | 18 條之時限=已套;系統級之拖曳與組合鍵由外部程式一次做完,本套件無從補做=刻意不套 | `unit-genLane`、`unit-splitKeys`、`unit-bkLinux`〈LIMIT-01〉、`api-lanes` T1～T8、S1～S3 |
| OPT-01 服務選項之讀取 | `maxConcurrent`、`maxQueue`、`queueTimeoutMs`、`logDetail`、`funLog` 為調校類選項,經 wsemi `getOptReader` 讀取:給了而無效者取預設,只在 `debug: true` 時提示一次,提示不含所給之值.安全設定(SEC-xx)、寫入目標(SEC-11、UDD-01)、埠(PRT-01)不在此列,無效即拒啟 | `git grep -n --untracked "= rd[(.]" -- src`(5,選項各 1) | 5 個選項=已套 | `api-lanes` O1、O2、`unit-security`(O4)、`api-failures` F9、`api-security-g`(`--log-detail`) |

**權限表**(GATE-01;`api-permissions` P1 以 `server.app.gate.table()` 逐條比對):

| 宣告 | 路由 |
|---|---|
| `'public'`(免 token,仍受 Host、Origin 檢查) | `GET /health` |
| `'public'`(只在 `driver: 'plugin'`;升級時另驗外掛之來源並互證配對碼,PLG-01、PLG-03) | `GET /plugin` |
| `'login'`(須 token) | `POST /chrome/open`、`GET /chrome`、`DELETE /chrome`、`POST /chrome/screenshot`、`POST /chrome/navigate`、`POST /chrome/mouse/{click,dblclick,drag,scroll}`、`POST /chrome/keyboard/{key,type}` |
| `{ can: 'evaluate' }`(須 token 且已開啟) | `POST /chrome/evaluate` |
| `{ can: 'system' }`(須 token 且未關閉) | `POST /screenshot`、`POST /mouse/{click,dblclick,drag,scroll}`、`POST /keyboard/{key,type}` |

**名額**(LANE-01;`test/tools/opStubs.mjs` 之 `OPS` 為測試端之規格值):

| 名額 | 路由 | 同時執行 | 理由 |
|---|---|---|---|
| `lifecycle` | `POST /chrome/open`、`DELETE /chrome` | 1 | `ChromeManager` 內已依序(LCK-01),此處限制等候 |
| `pageInput` | `/chrome/mouse/*`、`/chrome/keyboard/*` | 1 | 同一頁只有一組滑鼠與鍵盤,多步操作不可被插入 |
| `page` | `/chrome/screenshot`、`/chrome/navigate`、`/chrome/evaluate` | `maxConcurrent` | 不與頁面輸入排在一起:evaluate 可能正在等待一次點擊 |
| `systemInput` | `/mouse/*`、`/keyboard/*` | 1 | 整台機器只有一組滑鼠與鍵盤 |
| `systemScreenshot` | `/screenshot` | 1 | 不與系統輸入排在一起,長文字輸入中仍可截圖觀察 |

**升級 w-playwright 時須重查之文字與行為**(FAIL-01 者皆於 `src/util/failInfo.mjs`,`unit-failInfo` 只驗本套件對這些文字之處置;`closeP` 一列為 CHR-01 之前提,`unit-chromeClose` 以替身驗;`splitKeys` 與末列為 LIMIT-01 之前提,`api-lanes` S3 以自寫之等價替身驗.兩者皆不能發現上游改變):

| 用途 | 文字 | 出處 |
|---|---|---|
| `RE_CLOSED`:Chrome 已關閉 | `Target page, context or browser has been closed`、`Target crashed`、`Page crashed`、`Page has been closed`、`Navigation failed because page …`、`Execution context was destroyed…` | playwright-core |
| `RE_UNKNOWN_KEY`:不認得之鍵名 | `Unknown key: …`;系統級為 w-mousekey 之 `xdotoolToAhk: …`(鍵名於進後端之前已由 `isKnownKeys` 擋下,見 rulebook KEY-02,此比對只作後備) | playwright-core、w-mousekey(升級該套件時亦須重查) |
| `RE_NET`:導頁失敗之種類 | `page.goto: net::ERR_…` | playwright-core |
| 逾時 | 例外之 `name` 為 `TimeoutError` | playwright-core |
| `FIXED_TEXTS` 之前七項與 `code` 為 `E_LAUNCH_TIMEOUT`、`E_PW_VERSION` 者 | `browser launch failed` 等 | w-playwright |
| `splitKeys`:組合鍵之切法 | `Keyboard.press` 逐字元讀取,遇 `+` 且目前之鍵名非空即切開 | playwright-core |
| `closeP`:關閉只能做一次(CHR-01) | `BrowserContext.close()` 一開始 `isClosed()` 即為 true,再次呼叫立即返回,不等第一次關完 | playwright-core |
| 組合鍵之補做放開 | `Keyboard.press` 中途失敗時不放開已按下之鍵;`Keyboard.up` 對不認得之鍵名拋錯且不送出事件 | playwright-core |

**測試**:「失敗之 `error` 不含原文」類斷言,替身之例外文字須含可辨識之標記,並同時檢查回覆、操作紀錄、主控台三個出口;主控台攔截須展開物件(`test/tools/consoleText.mjs`),以 `String()` 組字會把物件縮成 `[object Object]`,洩漏也看不出來.並行送出之請求以請求編號對應其 `response` 事件,不用 `respTap` 之累計數(後者要求先送者先結束).
