# 累積經驗:安全預設、操作紀錄與請求關卡

本檔為 `experience.md` 之分冊(2026-12-30 起,只搬移),總說明與索引見該檔.內文之「本檔」「上節」「下表」等為拆分前之說法,所引之條號與節依索引找到所在之檔.

## 預設安全化(2026-10-26 screenctl-run01)

- **Hapi 特殊路由不跑路由層擴充點**:`server.ext('onPreAuth', …)` 在 `Hapi.server()` 建立之後才註冊,內建的 notFound 與 CORS 預檢(OPTIONS)特殊路由不會重建生命週期,故兩者**不經 `onPreAuth`**(實測:未註冊路徑無 token 回 404 非 401).因此「擋 Origin/Host」放 `onRequest`(涵蓋一切請求),「驗 token/功能開關」放 `onPreAuth`(涵蓋所有已註冊路由);不要把 Host/Origin 檢查挪到 `onPreAuth`.
- **缺 Host 標頭**:Node http 對 HTTP/1.1 缺 Host 先回 400,不會到閘門;測試只能斷言「400 或 403,絕不放行」.
- **測試時避免真的操作桌面/開 Chrome**:驗「請求通過閘門」改用「合法 token + 空/未知欄位 payload → Joi 400 VALIDATION」或「chrome 未開 → CHROME_NOT_OPEN」;列舉全路由時 POST 一律送 `{__probe__:1}`(schema 全為 `Joi.object`,不認得之鍵必 400),即使閘門壞掉也不會真的開 Chrome 或按鍵.
- **os.homedir() 在 Windows 讀 `USERPROFILE`**(POSIX 讀 `HOME`):測試預設 token 檔路徑時把兩者指到 `test/_tmp/…`,不碰真實家目錄.
- **自動產生 token 的寫檔時機**:須在 `server.start()` 成功後.若在啟動前寫,第二個實例因 port 衝突失敗時會覆寫執行中實例的 token 檔(變異 M14 驗證;只有「零設定=預設路徑」會踩到,明指且已存在之 tokenFile 是讀不是寫).
- **Windows 綁 `0.0.0.0` 可能觸發防火牆對話框(可見視窗)**:測試不實際綁非迴路位址;該路徑由 unit(`resolveSecurity`/`describeSecurity`/`createGate`)覆蓋,拒絕啟動路徑(不綁 port)則可在 api/g 層驗.
- **rollup 建置的外部模組要寫裸名**(`'fs'`、`'crypto'`,不是 `'node:fs'`;`toolg/gDistRollup.mjs` 之 externals 只列裸名),也避免新增未列入 externals 的內建模組(如 `net`).檢查法:`tmp` 內以相同設定建一次(不動 `./dist`)並對建出之 UMD 跑 smoke.
- **`dist/` 為舊碼**:發布流程會重建;但在重建前 `dist/w-screenctl.umd.js` 仍是不安全舊版.發布前閘門可加一條 `grep -c SCREENCTL_TOKEN dist/w-screenctl.umd.js` 應 ≥ 1.
- **修前紅的 L5 做法**:`git archive HEAD src g.mjs | tar -x -C tmp/…/old`,同一個跨站探測頁(另一 port 的 HTML,內含 `fetch`)讓受控 Chrome 開啟,舊碼下頁面可把受控 Chrome 導向任意位址;新碼下全部 `Failed to fetch`.
- **eslint**:既有測試檔本來就不符專案 eslint 規則(try/catch 單行大括號等),新增測試以 `eslint --fix` 整理過;`src/`、`g.mjs` 新碼須 0 error.
- **標頭解析從嚴(外審 sol 找出)**:Node 對重複的 `Host`/`Authorization` 只留第一個,閘門從 `request.headers` 看不到後者,要讀 `request.raw.req.rawHeaders` 計數;`String.prototype.trim()` 連 NBSP 都剪,不可用在標頭值(用只認 SP/HTAB 的 `ows`);設定值(token 檔內容、環境變數)才用 `trim()`.
- **Origin 白名單用 `new URL(x).origin` 正規化**:與瀏覽器送出之序列化同一表示法(去預設 port、小寫、去前導零、無效 IPv6/超界 port 直接丟錯);請求端逐字比對,不再 `toLowerCase()`(檢查之值即使用之值).尾斜線只容許一個.
- **清單設定不得默默丟棄非字串元素**:`allowedHosts:[false]` 若被丟成空清單,會讓環境變數設定的限制失效;一律丟 `SCREENCTL_CONFIG`.
- **token 檔寫入**:同目錄暫存檔 → `rename`(伺服器自有之預設檔)/`link`(使用者明指之檔,已存在→EEXIST 不覆寫);預設檔名對非預設位址加位址段,避免同 port 不同位址互蓋.測試以注入 `fsApi`(ENOSPC、半寫入)與 monkeypatch `fs.existsSync`(模擬「解析時不存在、寫檔時已被他人建立」)重現,不需真的磁碟滿.
- **外審的效益**:sol(gpt-6.1-sol/max)約 22 分鐘找到 16 條,屬實 15(1 條範圍外既有行為);其中最有價值的是「測試只用 Joi 400 證明系統級端點通過閘門」(→ 加 `opt.backend` 替身,有 token+合法 payload 才證明維持開啟)與「OPTIONS 例外使預設拒絕可被未來路由破壞」(→ 移除).提示詞用「功能正確性審查」措辭未被擋.
- **Edit 工具會把字串內的 ` ` 轉成字面 NBSP**:eslint `no-irregular-whitespace` 會報;改用寫檔腳本把字面字元換回轉義文字,或用 `String.fromCharCode`.
- **變異測試執行器必須隔離家目錄**:被變異的程式(例如預設 host 改回 `0.0.0.0`、拿掉非迴路檢查)會正常啟動並把自動產生的 token 寫到真實的 `~/.w-screenctl/`(2026-10-26 實際發生,留下 6 個孤兒 token 檔,事後清除並回驗).跑變異時對子行程設 `HOME`、`USERPROFILE` 指到暫存夾.另外這些變異會真的綁 `0.0.0.0` 的測試 port(防火牆對話框風險),只在確有必要的變異才跑.
## 操作紀錄與系統級開關(2026-10-26 screenctl-run02)

- **寫紀錄用 Hapi `response` 事件,不用 `onPreResponse`**:被 `onRequest` 接管(Origin／Host 拒絕)與 notFound／預檢特殊路由的請求,路由層擴充點(`onPreAuth`)不會執行,只有 `server.events.on('response')` 對所有請求都觸發.拒絕原因由閘門寫在 `request.app.denied`,事件處理函式讀它.〔2026-11-12 更正:原文把 `onPreResponse` 也列為「不會執行」並歸因於「server.ext 建立後才註冊」,與實測不符——特殊路由的 `rebuild` 只重建 postCycle,故**啟動前註冊**的 `onPreResponse` 對特殊路由與被 `onRequest` 接管的請求都會執行,只有 `onPreAuth` 等路由層擴充點不跑;**啟動後**才 `server.ext('onPreResponse')` 補掛者不會套到特殊路由.寫紀錄選 `response` 事件仍正確(它不受此限且恰一次)〕
- **參數摘要在 `onPreHandler` 取**(驗證之後):驗證失敗(400)的請求不會走到,因此不會把格式錯誤的 payload 記進去;被閘門攔下的請求也沒有摘要.
- **回應送出後才寫檔**:客戶端可能先收到回應、紀錄才落檔;**測試不得 sleep 或輪詢紀錄檔**(2026-10-30 起,見文末〈計時器相關測試〉):in-process 用 `test/tools/respTap.mjs` 等伺服器端 `response` 事件,子行程用 `test/tools/fileWait.mjs` 等 `fs.watch` 通知.「不應有紀錄」亦以事件序界定,不再用 300 ms 觀察窗.
- **單一字元鍵(逐鍵輸入密碼)的處理**:`/keyboard/key` 若逐字送密碼,鍵名本身就是密碼;規則:具名鍵與含 ctrl／alt／super／meta 的快捷鍵原樣記,其餘單一可印字元記 `<char>`.
- **紀錄寫入器的邊界**:延遲到首次寫入才建立目錄(建立 logger 與 bootRoutes 類測試不留檔);ENOENT 重建目錄重試一次;**每次寫入前都 `stat` 實際檔案大小,不快取**(外審 #7:快取在部分寫入失敗、兩個 logger 共檔、外部截斷時都會失準,實測 100 次部分寫入長到 11690 bytes);輪替失敗時丟棄而非繼續 append(有界優先於完整);單筆超大不拆行;`append` 部分成功後失敗要記 `dirty`,下一筆以 `\n` 開頭,否則連下一筆成功的紀錄也無法解析.連續失敗只警告一次,恢復後才再警告.
- **輪替要可還原**:先把目前檔改名到 `.rotating`(此步最常因檔案被占用而失敗,此時其他備份都還沒動),再 `.keep-1`→`.keep`、`.rotating`→`.1`;中途失敗把 `.rotating` 改回目前檔.反覆失敗不會吃掉歷史(外審 #11).
- **紀錄入檔前的清除要涵蓋所有載體,不只 body 與 Authorization**:拒絕事件發生在路由與驗證之前,Origin／Host／path 是未受信任字串,可帶帳密、query、甚至目前 token(例如把 token 誤放進 URL 路徑);因此 Origin／Host 僅在語法合法時記、path 對未註冊者遮蔽長片段、寫入器最後對現行 token 全文(原文與 JSON 跳脫兩種形式)清除.`about://user:pw@…` 也屬帳密載體,`stripUrl` 對所有協定一視同仁(外審 #1、#2).
- **開關型別要從嚴**:`0`／`[]`／`{}` 被當成「未給」會讓環境變數已關閉的功能被選項重開(外審 #3).安全相關開關只認布林、`0`／`1`、已知字串,其餘 `SCREENCTL_CONFIG` 拒絕啟動.
- **客戶端斷線後 `request.info.remoteAddress` 為空**(2026-10-26 以 `probe-abort.mjs` 實測):來源 IP 要在請求一開始(閘門之前)的 `onRequest` 先存進 `request.app.auditIp`.
- **用「位元組 vs 字元數」之類兩種估算做測試夾具,必須斷言夾具前提**(N40 首輪存活的教訓):夾具若讓兩種估算恰在同一點輪替,等於沒測.寫法:先算出兩種估算值並 assert 它們在目標點分歧,再**每寫一筆就檢查**(只看最後狀態,超限的檔案之後會被輪替掉而掩蓋).
- **測試／變異不得寫真實使用者目錄**:新增「預設寫入家目錄」的功能後,凡會啟動伺服器的測試都要同時 (a) 帶 `auditLogFile` 導向 `test/_tmp` 或 `auditLog:false`,(b) 把 HOME／USERPROFILE 指到測試夾(api 測試用 `apiHarness.useFakeHome`,g 子行程用 env,變異執行器對子行程設 env).並在每輪結束核對 `~/.w-screenctl` 不存在.
- **覆寫 USERPROFILE 會讓 Playwright 啟動 Chrome 逾時**(當時之訊息為 `launchPersistentContext timeout 20000ms`,2026-10-26 實測;2026-12-14 起改 wsemi `pmTimeout`,格式為 `launchPersistentContext timeout[20000ms]`):會啟動真 Chrome 的場景(L5 驗收)不要覆寫 HOME／USERPROFILE,改以 `SCREENCTL_TOKEN_FILE`、`SCREENCTL_AUDIT_LOG_FILE` 明指到 `tmp`;不啟動 Chrome 的測試／變異才覆寫.兩種做法都要在結束時核對 `~/.w-screenctl` 不存在.
- **系統級端點的測試安全**:變異可能拿掉 `SYSTEM_DISABLED` 判斷,故任何會對「真實 g 子行程」送系統級請求的測試只用 `/screenshot`(唯讀);鍵鼠請求一律走 `opt.backend` 替身;Chrome 請求走 `opt.chromeManager` 替身(含 `/chrome/open`,避免啟動真 Chrome).
- **MaxListenersExceededWarning**:`WScreenctl` 每個實例對 `process` 掛 SIGTERM/SIGINT `once` 監聽且 `stop()` 不移除(既有行為,未改);同一行程起超過 10 個實例的測試需 `process.setMaxListeners`.

## 升 @hapi/hapi 21.4.13:Host 先行驗證之調適(2026-11-12 ds-scr;規則見 rulebook〈SEC-14〉)

- **現象**:21.4.13 的 `Info` 建構子對 Host 做 RFC 9112 3.2 驗證(私有 `request._hostError`),`_onRequest` 開頭即拋,**早於所有 `onRequest` 擴充**;本套件的 Host 閘門與 `auditIp` 擴充因此跑不到,原回 403 的格式異常 Host 變成 Hapi 的 400 Boom,且 `app.denied` 未設(操作紀錄不寫)。升相依版時,「新版新增前置驗證」與「舊版自動做、新版移除」同為要掃的軸:凡在 `onRequest` 內做的拒絕,都要問「Hapi 會不會先擋」。
- **探測結果(tmp 探針,Node 24)**:被 Hapi 先行擋下的請求**仍走** `onPreResponse`(此時 `request.response` 為 Boom 400、`request.headers.host` 為原值、`request.path` 為原路徑、`request.route` 為內建 notFound 特殊路由)與 `response` 事件(各恰一次);`onRequest` 擴充沒被呼叫。故以**公開 API** 的 `onPreResponse` 補:Boom 400 且本套件自己的 Host 判定(`hostVerdict`)為拒絕 → 換成 403 FORBIDDEN_HOST + `app.denied`。**不讀私有欄位、不比對錯誤訊息文字**。
- **判定共用**:`hostVerdict` 為 onRequest 與 onPreResponse 的唯一判定,兩處不各寫一份;單元測試以「同一組輸入兩個擴充的拒絕與否、訊息必須一致」鎖住(4 種設定 × 多種 Host × 有無重複標頭)。
- **來源位址**:被 Hapi 先擋的請求不經 `auditIp` 擴充,改用 Hapi 公開選項 `info: { remote: true }`(請求建立時即快取位址);測試以 `server.decorate('request', …, { apply: true })` 在「請求建立後、生命週期前」銷毀 socket 製造斷線——不用 `server.ext`,因**啟動後才補掛的 `onPreResponse` 不套到特殊路由**(實測),而 H.start 回傳時已啟動。變異 M5(拿掉 `info.remote`)該案轉紅。
- **hapi 比本套件更寬/更嚴**:Hapi 的 `hostRx` 為 `^(?:\[[\w:.%~-]+\]|[\w.~!$&'()*+,;=%-]*)(?::\d*)?$`;本套件 `HOST_HEADER_RE` 的字元集與 port 形式皆為其子集 → 本套件放行者 Hapi 必放行(實證:兩者差異見 rulebook SEC-14 表)。Hapi 放行而本套件擋(空值、空 port、括號內非 hex、`%`、`,`、白名單外名稱、NBSP 包夾〔Hapi 先 `trim()`〕)走原 onRequest 路徑,行為不變。唯一不能維持 403 的是「非迴路又未設 allowedHosts」(刻意不檢查 Host)——格式異常者現由 Hapi 回 400 且不寫紀錄,屬 Hapi 先行驗證所致,見〈已知落差〉。`:authority` 與 Host 不符的 400 在 HTTP/1.1 listener 不可達(Node 解析器對 `:authority` 標頭名直接 400,Hapi 不會看到)。
- **Node `http` 用戶端會把空的 Host 換成預設 Host**(`headers: { host: '' }` 實際送出 `127.0.0.1:port`):測空 Host 須用 `rawSocket` 送 `Host: \r\n`。
- **變異執行器(用完即棄,未留存)**:以 Write 寫成單檔腳本,逐項把 src 的一段文字換掉(`from` 須恰出現一次)再跑受影響三檔,try/finally 還原被變異檔,全程 `quiet-run --lock`;跑完以 `git diff --stat` 核對 src 只剩預期差異。變異執行期間不要同時改 src／測試檔(執行器是在原檔上改)。「拿掉某行/某選項」的變異才抓得到「測試其實沒涵蓋該調適」;只改條件式的變異則驗證各分支案例。

## 請求改由關卡負責、失敗分類、名額與時限(2026-12-24 gs1531;規則見 rulebook_server)

- **並行請求之測試以請求編號對應結束事件**:`test/tools/respTap.mjs` 之 `request()` 以「已送出數＝已結束數」同步,後送者先結束時會一直等不到.並行之案各請求帶自己之編號標頭,以該請求自己之 `response` 事件判定(寫法見 `test/api-lanes.test.mjs` 之 `issue`／`send`);單一請求之案仍用 `respTap`.
- **驗本體過大(413)須真的送完所宣告之本體**:Hapi 把超過上限之本體收完才回覆;只宣告長度而不送、或以 chunked 送出者得到的是連線中斷(操作紀錄 499、`ABORTED`).測試之本體以空白湊足長度,並明給 `content-length`.
- **本體時限之案須自寫用戶端**:`rawHttp` 之 `rawSocket`、`rawRequest` 閒置滿 10 秒即自行斷線,早於伺服器之本體時限,會把「伺服器中斷」測成「請求端離開」.案內以 `node:net` 分段送出,自身等候上限另訂.
- **無法解碼之路徑段是否為 400,看有沒有帶路徑參數之路由**:本套件之路由皆無路徑參數,這種路徑得 404;自加帶參數之路由後才得 400(並記為被拒絕者).
- **允許之來源對未註冊路徑之預檢,404 亦帶 `access-control-allow-origin`**:關卡對允許之來源一律輸出此標頭(使瀏覽器讀得到失敗內容),改前只有 GET 之 404 帶.不輸出放行之方法與標頭,未列之來源仍為 403 且沒有任何放行標頭.
- **空值之 `Host` 在綁非迴路位址且未設 `allowedHosts` 時照收**(改前相同);設了 `allowedHosts` 即 403.
- **停止後再啟動同一個 server 是可用的**(改前實測):名額於停止時關閉,須在 `onPreStart` 重新開放,否則再啟動後每個操作都得 503.
- **`wpw.setBrowserTypeForTest` 之替身須同時含 `launch` 與 `launchPersistentContext`**,只給後者會在設定當下拋錯.
- **「主控台不含某文字」之斷言要先展開物件**:關卡之紀錄為(標籤, 摘要物件, 例外),以 `String()` 或 `join` 轉換只得 `[object Object]`,斷言恆真;用 `test/tools/consoleText.mjs`.
- **帳本之盤點指令用 BRE**:`|` 在 markdown 表格內須寫成 `\|`,以 `-E` 之指令照抄後 `\|` 變成字面之直線而命中 0.改用不帶 `-E` 之 `git grep -n --untracked`(BRE 之 `\|` 即「或」),表內文字可直接執行.寫完逐條實跑,核對命中數.
- **組合鍵失敗會留下按住之修飾鍵**(以受管 headless shell 實測):頁面級送出最後一鍵不認得之組合鍵,例外拋出後再按 `a`,`event.ctrlKey` 為 `true`;經本服務送同一鍵名(400)後再按 `a` 為 `false`.補做原為四個修飾鍵一併送出放開,已改為依所送之 `keys` 逐鍵放開:固定四鍵漏掉一般鍵(`a+` 接不認得之鍵名)與 `ControlRight` 類,且頁面會收到從未按下之鍵之 keyup.
- **變異檢查之擊殺須複核轉紅之案**:`chromeManager` 之清理寬限與啟動失敗各案含以實際時間判斷之上限(5 秒、10 秒),整機滿載時會偶發轉紅,在附 `--bail` 之變異檢查中成為與變異無關之假擊殺.該檔排在所選測試之最後,跑完再核對「轉紅案所在檔是否會載入被改之檔」,不合者重跑.
- **變異檢查之選檔**:排除會起瀏覽器、起 `g.mjs` 子行程或真後端之檔(`api-chromeLaunch`、`api-security-g`、`api-bkLinux`、`momo.e2e`),並以預載守門把系統後端所匯入之模組換成「一呼叫即拋錯並記一行」者;家目錄指到空夾,避免變異改走預設之權杖檔與紀錄檔.
