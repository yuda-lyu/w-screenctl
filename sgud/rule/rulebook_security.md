# 規則帳本:預設安全規則

本檔為 `rulebook.md` 之分冊(2026-12-29 起,只搬移),總說明與索引見該檔.內文之「本檔」「上節」「下表」等為拆分前之說法,所引之條號與節依索引找到所在之檔.

## 一、預設安全規則(SEC-xx)

**單一擁有者**:設定解析與 token 檔為 `src/security.mjs`;請求之驗證(Host、Origin、token、功能開關)與失敗之回覆由 w-serv-gate 負責,`src/genGate.mjs` 為唯一之建立處(權限表與失敗回覆之規則見 `rulebook_server.md` GATE-01、GATE-02、FAIL-01);`src/WScreenctl.mjs` 只負責接線與各路由之宣告.判準詞:已套/未套/刻意不套.測試標題內之 `Rxx` 與本節 `SEC-xx` 同號(R01=SEC-01…).

**測試檔與指令**(單檔指令自行編寫,不加 `.mocharc.json`;port ≥ 8000 固定):

| 檔 | 層 | port | 內容 |
|---|---|---|---|
| `test/unit-security.test.mjs` | unit | 無 | `security.mjs` 之設定解析、迴路判定、token 檔、啟動輸出 |
| `test/api-security.test.mjs` | api | 8731~8738 | 真 Hapi + 真 HTTP;`rawRequest` 可自訂 Host/Origin,`rawSocket` 可送重複標頭;系統級端點以 `opt.backend` 替身驗證(不碰真實桌面) |
| `test/api-security-g.test.mjs` | api | 8751~8773 | 真子行程 `node g.mjs`(隱藏視窗、輸出導向 `test/_tmp`;子行程 HOME／USERPROFILE 指到測試夾,預設帶測試夾內之 `SCREENCTL_AUDIT_LOG_FILE`) |
| `test/unit-audit.test.mjs` | unit | 無 | `auditLog.mjs`(摘要、遮蔽、紀錄項組裝、輪替、寫檔失敗)與操作紀錄／系統級開關之設定解析、能力輸出 |
| `test/api-audit.test.mjs` | api | 8741~8748、8848 | 真 Hapi + 真 HTTP;系統級後端與 Chrome 以 `opt.backend`、`opt.chromeManager` 替身注入(不碰桌面、不啟動 Chrome);HOME 指到測試夾 |
| `test/api-permissions.test.mjs` | api | 8801、8802 | 20 條路由之權限、Host、Origin、請求行(見 `rulebook_server.md` GATE-01、GATE-02);被拒絕者之 `path`(AUD-03) |
| `test/api-failures.test.mjs` | api | 8803~8806 | 失敗之回覆、操作紀錄、主控台(同上 FAIL-01) |
| `test/api-lanes.test.mjs` | api | 8807~8812 | 名額、時限、補做放開、選項(同上 LANE-01、LIMIT-01、OPT-01) |
| `test/tools/rawHttp.mjs` | 輔助 | — | `rawRequest`(node:http)、`rawSocket`(原始 TCP) |
| `test/tools/apiHarness.mjs` | 輔助 | — | api 測試共用:伺服器啟停、環境隔離(SCREENCTL_*／PORT／CHROME_USER_DATA)、假 HOME、console 攔截(`captureConsole`;文字由 `test/tools/consoleText.mjs` 展開,物件不縮為 `[object Object]`);`defaults()` 讓每個 `start()` 預設帶測試夾內之 `auditLogFile`;匯入時一併裝上 `denyBrowser.mjs` |
| `test/tools/denyBrowser.mjs` | 輔助 | — | 裝上 w-playwright 之 `denyBrowserForTest`:整個行程掛著,一律拒絕並計次(PW-07);自檢為 `test/unit-denyBrowser.test.mjs`(不用埠) |
| `test/tools/opStubs.mjs` | 輔助 | — | 18 條操作路由之一覽(名額、時限為規格值,寫死於此)與系統後端、Chrome 管理器之替身 |

```bash
node node_modules/mocha/bin/mocha.js --no-parallel test/unit-security.test.mjs test/api-security.test.mjs test/api-security-g.test.mjs test/api-permissions.test.mjs --timeout 60000
```

(多套件同時作業之環境以其測試鎖工具包住上列指令.)

| 規則 | 須長成什麼樣 | 盤點指令 | 站點全集與判準 | 測試 |
|---|---|---|---|---|
| SEC-01 預設只綁本機 | `DEFAULT_HOST='127.0.0.1'`;Hapi `host` 取自 `sec.host`,不得寫死其他值 | `git grep -n --untracked "0\.0\.0\.0" -- src g.mjs service`;`git grep -n --untracked "host:" -- src` | `0.0.0.0` 僅出現在說明文字(`WScreenctl.mjs` 之 JSDoc 1 處、service 註解 2 處)=已套;`Hapi.server({host})` 唯一站點=已套 | R01(unit、api、g) |
| SEC-02 全路由預設須 token | 每條路由以 `gate.route` 註冊並宣告 `gate`(GATE-01);免 token 只有 `'public'`,且只給 `GET /health`;沒有宣告之路由一律 403 `UNDECLARED`.驗證先於本體之讀取.外掛驅動者另有 `GET /plugin` 為 `'public'`:一般請求只得 426,升級者另經 SEC-16 | `git grep -n --untracked "genRoute('" -- src`(20 列,第 3 個引數為宣告;`'public'` 恰 1 列) | 20 條=已套;自加路由須經 `server.app.gate.route` | R02、R03、R04;`api-permissions` P1、P2、P4 |
| SEC-03 定時比較 | token 之比對由 w-serv-gate 負責,本套件不得自行比對 | `git grep -n --untracked "timingSafeEqual\|headers\.authorization" -- src`(應為空) | 本套件之站點=0=已套 | `api-security` R02;比對之實作由 w-serv-gate 之測試驗 |
| SEC-04 CORS 預設關 | 各路由只給 `cors: { maxAge: 600, credentials: false }`,允許之來源由關卡依 `allowedOrigins` 補上;清單為空時不開 CORS | `git grep -n --untracked "cors" -- src`(2:`WScreenctl.mjs` 之 `genRoute` 1、`security.mjs` 之啟動輸出 1) | 唯一站點=`genRoute`=已套;不得出現 `cors: true`、`origin: ['*']` | R05、R10;`api-permissions` P6 |
| SEC-05 Origin 白名單 | 有 `Origin` 標頭而與 `allowedOrigins` 不逐字相同→403 `FORBIDDEN_ORIGIN`(由關卡判定,任何路徑皆同);設定值經 `normalizeOrigin`(形狀檢查 + `new URL().origin`)正規化成瀏覽器表示法,只容許一個尾斜線;`*`、`null`、萬用字元、非 http(s)、含路徑、無效 IPv6、超界 port、非字串元素者啟動即拒絕.取值只經 `pickList`(選項 > 環境變數;`allowedHosts` 相同):**空陣列為明確指定「不追加」,不看環境變數;其餘沒有任何元素者(空字串、純空白、只有逗號、元素皆為空白之陣列〔命令列給空字串即此〕)視為未給,改用環境變數**.拒啟訊息之形式與其他設定相同:`refusing to start: invalid <名稱>[<i>]: must be …`,**不含所給之值**;`<名稱>` 為實際來源(選項名,或環境變數名;命令列旗標用選項名),`<i>` 自 0 起、空白元素亦計入(跨套件規格〈輸入參數之檢測機制〉V19、V20;`allowedHosts` 相同).正規化後以 `Set` 去重,保留第一次出現之次序(`allowedHosts` 相同;不逐一比對既有元素,清單變長時啟動耗時不成平方成長) | `git grep -n --untracked "normalizeOrigin\|ORIGIN_RE\|toList(" -- src`(7,皆於 `security.mjs`);`git grep -n --untracked "pickList(" -- src`(3:定義 1、`allowedOrigins`、`allowedHosts`);`git grep -n --untracked "allowedOrigins:" -- src/genGate.mjs`(1) | 設定=`resolveSecurity`、`normalizeOrigin`、`pickList`、`toList`;判定=關卡=已套 | R05、R10(`unit-security` 之「空字串與純空白視為未給」、`api-security` 同名案);拒啟訊息:`unit-security`〈R05/R06 … 之拒啟訊息〉、`api-security-g`〈R05/R06 白名單之元素無效〉;去重:`unit-security`〈R05/R06 白名單去重〉;`api-permissions` P6 |
| SEC-06 Host 檢查 | 綁迴路時 `Host` 須在 {localhost,127.0.0.1,[::1],綁定位址,allowedHosts};缺/格式異常/重複、請求行為完整網址而其主機與 `Host` 不同→403 `FORBIDDEN_HOST`(缺 Host 先被 Node 以 400 擋).同一 IPv6 位址之各種寫法視為相同.名單由 `resolveSecurity` 之 `hostSet` 給,**判定只在關卡** | `git grep -n --untracked "hostCheck\|hostSet" -- src`(名單之組成在 `security.mjs`;取用只有 `genGate.mjs` 1 列);`git grep -n --untracked "rawHeaders\|headers\.host" -- src`(2:`auditLog.mjs` 記錄 host 欄 1、`pluginLink.mjs` 之 `getRaw` 1〔把原標頭交給關卡判定,不自行判定〕) | 站點=`genGate` 之 `allowedHosts`=已套;非迴路且未設 `allowedHosts` 時不限名稱=刻意不套(token 為唯一防線,README/SECURITY 已載),格式不合、重複、與請求行不同者仍 403,空值照收 | R06(`unit-security`、`api-security`);`api-permissions` P5、P7 |
| SEC-07 高權限端點開關 | `/chrome/evaluate` 宣告 `{ can: 'evaluate' }`、7 條系統級路由宣告 `{ can: 'system' }`;關卡於 token 驗證後、本體讀取前依開關回 403(`EVALUATE_DISABLED`、`SYSTEM_DISABLED`);不認得之權限名稱一律拒絕 | `git grep -n --untracked "{ can: '" -- src`(`WScreenctl.mjs` 之 `EVALUATE`、`SYSTEM` 各 1,另 `genGate.mjs` 之說明 1) | evaluate 預設關=已套;系統級刻意維持預設開(本套件主要用途,受 token 保護),可整批關閉(AUD-06) | R07;`api-permissions` P3、P4 |
| SEC-08 非迴路須 token | `resolveSecurity` 對非迴路 host 無 token(含空字串/空白/不存在之 tokenFile)丟 `SCREENCTL_CONFIG` 並於綁 port 前拒絕;訊息以來源之名稱(`host` 或 `SCREENCTL_HOST`)開頭,不含所給之值 | `git grep -n --untracked "refusing to start" -- src` | 站點=`resolveSecurity`;不得有自動產生 token 後在非迴路啟動之路徑 | R08 |
| SEC-09 token 來源與持久化 | 優先序 選項>環境變數>token 檔>自動產生;自動產生者在 `server.start()` 成功後才 `persistToken`;不印 token 全文 | `git grep -n --untracked "persistToken\|describeSecurity\|console\." -- src/WScreenctl.mjs src/security.mjs` | 寫檔站點=`WScreenctl.mjs` 啟動後一處;log 站點=`describeSecurity` 與 `WScreenctl.mjs` 之 `running at`,均不含 token 變數 | R09 |
| SEC-10 設定值驗證 | `allowedOrigins`/`allowedHosts`/`enableEvaluate` 不合規格即拒絕啟動,不退化為寬鬆值 | `git grep -n --untracked "configError(" -- src` | 站點=`security.mjs` 內各 `configError`;皆回 `code='SCREENCTL_CONFIG'` | R10、unit-security |
| SEC-11 驗證不可停用 | token 只認非空字串(wsemi `trim` 後;`trim` 對非字串回空字串,故其餘型別/空值=未給);格式 16~256 可印字元.**選項 `tokenFile`、`auditLogFile` 為寫入目標,給了而無效即 `SCREENCTL_CONFIG` 拒啟**:只有 `undefined`、`null` 為未給,其餘以 `chkPath(v,<名>,{nonBlank:true})` 檢查(`pickPath`;訊息固定、不含所給之值,不改用環境變數;寫法同 UDD-01).環境變數空字串或純空白視為未給 | `git grep -n --untracked "TOKEN_RE\| trim(" -- src/security.mjs`(12);`git grep -n --untracked "pickPath(" -- src`(5:定義 1+呼叫 4,含 UDD-01 與 `pluginTokenFile`);`git grep -n --untracked "function str(" -- src`(應為空,見 CFG-02) | 站點=`resolveSecurity`(host、token、tokenFile、auditLogFile 共 4 類來源)=已套;`tokenFile` 於已由選項或環境變數取得 token 時不檢查(不會用到);不得新增「無 token 模式」選項或旗標;`g.mjs` 不提供 `--token` | R11(unit、api、g) |
| SEC-12 標頭嚴格解析 | 標頭外圍空白只認 SP/HTAB、重複之 `Host`/`Authorization` 一律拒絕,由關卡負責;本套件不得另行解析標頭 | `git grep -n --untracked "rawHeaders\|headers\.\(host\|authorization\|origin\)" -- src`(3:`auditLog.mjs` 之 host、origin 欄 2,`pluginLink.mjs` 之 `getRaw` 1) | 本套件之解析站點=1:外掛端點須知道 `Origin` 是否恰一個(Node 合併重複之標頭),見 SEC-16;其餘=0=已套 | `api-security` R02、R06(`rawSocket` 案) |
| SEC-13 token 檔寫入 | 只經 `persistToken`:先寫同目錄暫存檔(檔名由 wsemi `genTmpFilePath` 產生,前綴 `.<目標檔名>.` 過長者截短,故目標檔名接近一段之上限時仍可寫入;`wx`,0600)再 `rename`(取代模式)或 `link`(新建模式;已存在→EEXIST 不覆寫);失敗清暫存檔;預設檔名含非預設位址;明指之檔用新建模式 | `git grep -n --untracked "writeFileSync\|renameSync\|linkSync\|persistToken" -- src` | 寫檔站點=`persistToken` 內與 `WScreenctl.mjs` 之 `saveToken`(啟動後為 token 與外掛配對碼各呼叫一次)=已套;`exportPlugin.mjs` 之寫檔為匯出之資料夾,見 PLG-11;不得在 `server.start()` 之前寫 | R09 |
| SEC-14 Hapi 先行之 Host 驗證 | Hapi 於所有擴充之前即對格式不合之 Host 回 400;關卡把它改為 403 `FORBIDDEN_HOST` 並計入結果,故與其他 Host 失敗同樣回覆、同樣記一筆(綁定位址、有無 `allowedHosts` 皆同).`Hapi.server({ info: { remote: true } })` 使來源位址於請求建立時即取下(該類請求不經 `auditIp` 擴充) | `git grep -n --untracked "info: { remote" -- src`(1);`git grep -n --untracked "onPreResponse\|_hostError\|Invalid host header" -- src`(應為空:本套件不自行改寫 Hapi 之回應) | 站點=`WScreenctl.mjs` 之 `Hapi.server` 1 處=已套 | `api-security` R06(`HAPI_REJECTED_HOSTS`、契約全表)、`api-audit`(A02/A03);非迴路設定見 `api-permissions` P5(關卡取該設定而只聽 127.0.0.1) |
| SEC-15 請求目標不含路徑或無法解析者回 400 | 由關卡於 Host、Origin 判定之後拒絕:400 `BAD_REQUEST`、`bad request`,並記一筆(`path` 為空字串);`OPTIONS *` 同此(`path` 為 `*`);無法解析者同此(`path` 為 `<invalid>`,見 AUD-03).不論方法與有無 token.Host、Origin 不合者仍為 403 | `git grep -n --untracked "ext('onRequest'" -- src`(1:`WScreenctl.mjs` 之來源位址,須在 `gate.attach` 之前註冊,否則被拒絕之請求記不到位址) | 本套件不自行判斷=已套 | R15(`api-security-g`);`api-permissions` P5、P7 |
| SEC-16 外掛端點之來源為另一種類 | `/plugin` 之升級請求之 `Origin` 須恰一個標頭且以 `chrome-extension://` 或 `moz-extension://` 開頭,否則 403 `FORBIDDEN_ORIGIN`;與 `allowedOrigins`(網頁之白名單)無關,不得把外掛之來源加入該清單,也不得以該清單放行本端點.送入關卡判定 Host 之請求不含 `Origin`.來源只是第一道,認定身分靠配對碼之互證(PLG-03) | `git grep -n --untracked "isPluginOrigin(" -- src`(2:定義、`upgrade`);`git grep -n --untracked "extension://" -- src/pluginLink.mjs`(1) | 站點=`pluginLink.mjs` 一處=已套 | `api-plugin` PLG-01(來源 12 種、重複之標頭) |

**破壞性變更紀錄**:2026-10-26 預設安全化(只綁本機、必須 token、關 CORS、evaluate 預設關),詳 README〈Upgrade Notes〉與 `SECURITY.md`.起因 OSV MAL-2026-13618.
