# 累積經驗

本檔為執行工作時特有之累積經驗,留給後續之嘗試、執行與判斷,由agent自行編列、擴充與維護.過長時抽出舊者為`experience_<年月日>.md`,並於本檔註明何時抽出.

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

## 計時器相關測試(2026-10-30 tm-screenctl;規則見 rulebook〈TM-xx〉)

- **探測先於設計**:原以為「客戶端中途斷線,Hapi 會在斷線當下發 `response` 事件」,以 `tmp` 探測腳本實測為否——**請求本體已收完之斷線,Hapi 不發事件,`response` 要等 handler 完成才來**(Node 24 + @hapi/hapi 21.4.9).因此「已斷線」改由伺服器端 `socket.once('close')` 界定,不能拿 response 事件當斷線訊號.凡設計事件閘門,先用探測腳本印出事件的實際先後與時刻.
- **稽核紀錄的同步點=Hapi `response` 事件**:podium 同步、依註冊順序呼叫,稽核監聽器先註冊且同步 append,故測試端掛在其後的監聽器被呼叫時,檔案已是最終狀態(探測實測:tap 事件發生時 `lines` 已含該筆;404／成功預檢不寫、被拒預檢寫).「不該有」類斷言因此不需觀察窗.限制:若稽核寫入器日後改非同步,此同步點失效,須先在 src 加寫入完成回調.
- **子行程的紀錄檔用 `fs.watch` 等行數**(`test/tools/fileWait.mjs`):先建監看再檢查,看門狗逾時時若檔案其實已達標,訊息會註明「fs.watch 未通知」,以便辨識監看漏報.
- **`mock.timers` 只假造 `Date` 即可驗「耗時 ms」**:Hapi 以 `Date.now()` 記 `received`／`responded`,handler 以閘門停住、測試推進 250 ms 後放行 → `ms === 250`;socket 逾時、看門狗等真實計時器不受影響(看門狗須用模組載入時保存之 `setTimeout`).
- **`loadPreload` 的環境變數不可用 `SCREENCTL_` 開頭**:`api-security-g` 的 `cleanEnv` 與 `apiHarness.clearEnv` 會清掉 `SCREENCTL_*`,子行程(`node g.mjs`)就收不到負載;故不用 `SCREENCTL_`.
- **負載執行器來源與環境變數(2026-10-30 起)**:`test/tools/loadTrial.mjs`＋`loadPreload.mjs` 自 wsemi(≥1.9.33)`test/tools/` **兩檔同時整份複製**,不各自修改(原複製自 w-mousekey、環境變數 `LT_*`,已汰換);環境變數統一 `WSEMI_LT_LAG`／`WSEMI_LT_PROBE`／`WSEMI_LT_DIAG`,測試之清環境變數處只清 `SCREENCTL_*`／`PORT`／`CHROME_USER_DATA`,不會清掉 `WSEMI_LT_*`.升版時以 `cmp node_modules/wsemi/test/tools/loadTrial.mjs test/tools/loadTrial.mjs`(與 `loadPreload.mjs`)驗位元組全等.與舊版差異:不退出失敗鍵 `(mocha did not exit)`;`--run-max` 預設 900 秒(單次逾 15 分須明給 `--run-max 0` 或更大值);`--exit-grace` 即 `--hang-sec`.
- **`momo.e2e` 含於 `npm test` 的 glob**(`test/*.test.mjs`),會開有頭 Chrome 並連外網;跑全套前先確認桌面無人操作(`quser` 的閒置時間),否則排除該檔另跑.(2026-12-04 起預設略過,不必再排除,見下節.)

## 升 @hapi/hapi 21.4.13:Host 先行驗證之調適(2026-11-12 ds-scr;規則見 rulebook〈SEC-14〉)

- **現象**:21.4.13 的 `Info` 建構子對 Host 做 RFC 9112 3.2 驗證(私有 `request._hostError`),`_onRequest` 開頭即拋,**早於所有 `onRequest` 擴充**;本套件的 Host 閘門與 `auditIp` 擴充因此跑不到,原回 403 的格式異常 Host 變成 Hapi 的 400 Boom,且 `app.denied` 未設(操作紀錄不寫)。升相依版時,「新版新增前置驗證」與「舊版自動做、新版移除」同為要掃的軸:凡在 `onRequest` 內做的拒絕,都要問「Hapi 會不會先擋」。
- **探測結果(tmp 探針,Node 24)**:被 Hapi 先行擋下的請求**仍走** `onPreResponse`(此時 `request.response` 為 Boom 400、`request.headers.host` 為原值、`request.path` 為原路徑、`request.route` 為內建 notFound 特殊路由)與 `response` 事件(各恰一次);`onRequest` 擴充沒被呼叫。故以**公開 API** 的 `onPreResponse` 補:Boom 400 且本套件自己的 Host 判定(`hostVerdict`)為拒絕 → 換成 403 FORBIDDEN_HOST + `app.denied`。**不讀私有欄位、不比對錯誤訊息文字**。
- **判定共用**:`hostVerdict` 為 onRequest 與 onPreResponse 的唯一判定,兩處不各寫一份;單元測試以「同一組輸入兩個擴充的拒絕與否、訊息必須一致」鎖住(4 種設定 × 多種 Host × 有無重複標頭)。
- **來源位址**:被 Hapi 先擋的請求不經 `auditIp` 擴充,改用 Hapi 公開選項 `info: { remote: true }`(請求建立時即快取位址);測試以 `server.decorate('request', …, { apply: true })` 在「請求建立後、生命週期前」銷毀 socket 製造斷線——不用 `server.ext`,因**啟動後才補掛的 `onPreResponse` 不套到特殊路由**(實測),而 H.start 回傳時已啟動。變異 M5(拿掉 `info.remote`)該案轉紅。
- **hapi 比本套件更寬/更嚴**:Hapi 的 `hostRx` 為 `^(?:\[[\w:.%~-]+\]|[\w.~!$&'()*+,;=%-]*)(?::\d*)?$`;本套件 `HOST_HEADER_RE` 的字元集與 port 形式皆為其子集 → 本套件放行者 Hapi 必放行(實證:兩者差異見 rulebook SEC-14 表)。Hapi 放行而本套件擋(空值、空 port、括號內非 hex、`%`、`,`、白名單外名稱、NBSP 包夾〔Hapi 先 `trim()`〕)走原 onRequest 路徑,行為不變。唯一不能維持 403 的是「非迴路又未設 allowedHosts」(刻意不檢查 Host)——格式異常者現由 Hapi 回 400 且不寫紀錄,屬 Hapi 先行驗證所致,見〈已知落差〉。`:authority` 與 Host 不符的 400 在 HTTP/1.1 listener 不可達(Node 解析器對 `:authority` 標頭名直接 400,Hapi 不會看到)。
- **Node `http` 用戶端會把空的 Host 換成預設 Host**(`headers: { host: '' }` 實際送出 `127.0.0.1:port`):測空 Host 須用 `rawSocket` 送 `Host: \r\n`。
- **變異執行器(用完即棄,未留存)**:以 Write 寫成單檔腳本,逐項把 src 的一段文字換掉(`from` 須恰出現一次)再跑受影響三檔,try/finally 還原被變異檔,全程 `quiet-run --lock`;跑完以 `git diff --stat` 核對 src 只剩預期差異。變異執行期間不要同時改 src／測試檔(執行器是在原檔上改)。「拿掉某行/某選項」的變異才抓得到「測試其實沒涵蓋該調適」;只改條件式的變異則驗證各分支案例。

## 改經 w-playwright 啟動 Chrome(2026-11-13 pm-sc;規則見 rulebook〈PW-xx〉)

- **啟動會帳號鎖定之風險**:Windows 上 Chrome 153 起每啟動一次即累計一次錯誤密碼(10 分鐘 10 次鎖帳號)。本套件之真 Chrome 啟動只有 `chromeManager._launch` 一處,測試裡只有 `momo.e2e`(有頭＋外網)。凡會啟動真 Chrome／Edge／完整 Chromium 者,前後以 `cscript //nologo <badpw.js> <帳號>` 讀錯誤次數;agent 不自跑 `momo.e2e`。
- **接線測試之寫法**:`wpw.setBrowserTypeForTest({ launch, launchPersistentContext })` 之替身收到的是 w-playwright **合併後**之選項,故斷言「恰一個 `--disable-features`、為最後元素、含 `getPlaywrightInfo().defaultDisableFeatures`＋`guardFeatures`＋`Translate`」;每案斷言替身呼叫次數(依賴樹有兩份 w-playwright 時替身可能空過)。真路徑以替身之 `next({ ...o, channel: undefined, headless: true })` 交回 w-playwright 真啟動 **headless shell**(不觸發 LogonUser);替身之 fake page 沒有 `screenshot`,截圖成功即證明拿到真 context。
- **`W_PLAYWRIGHT_LOGON_GUARD=1` 時替身路徑仍會讀錯誤次數**:w-playwright 之 `prepare` 先做登入守門再呼叫替身(`channel:'chrome'` 屬非 headless shell),每次約 0.1 秒(cscript)。次數 ≥1 時接線測試以 `E_LOGON_GUARD` 失敗——是應停止之訊號,不放寬。不得覆寫該環境變數,故 `E_LOGON_GUARD` 一格無測試。
- **`PWDEBUG`／`SELENIUM_REMOTE_URL` 可於測試內暫設再還原**:w-playwright 每次呼叫時讀 `process.env`(`PWDEBUG` 另有載入時快照,載入時未設即不影響);替身 0 次、`E_ENV`。`mocha --parallel` 之 worker 會重用,須 `finally` 還原。
- **只驗合併後之選項,`Translate` 會成等價變異**:Playwright 1.64.1 之預設停用 18 項本即含 `Translate`,拿掉本套件自給之 `--disable-features=Translate` 時合併後結果不變。要鎖住本套件之意圖,另以測試端包裝 `wpw.launchChromiumPersistent`(記錄後照常轉呼叫、`finally` 還原;主檔匯出物件可寫)斷言**合併前**之 `args`(外審 terra F7)。舊碼之 bug 是「自給一串蓋掉 Playwright 那一串」(只剩 `Translate`,其餘 17 項與守門皆失效)。
- **修前紅之安全作法**:新測試對 HEAD 版 `chromeManager.mjs` 跑之前,先在副本位置以 `import.meta.resolve('playwright')` 確認**無法解析**(`npm uninstall playwright` 後);可解析時 HEAD 碼會直接以 playwright 啟動真 Chrome,不得跑。變異一律以替身 context 模擬「不經 w-playwright」,不寫直接呼叫 playwright-core 之變異。
- **`userDataDir` 只解析相對路徑**:w-playwright 介面要求非空 `userDataDir` 為絕對路徑;Playwright 用戶端原本是「絕對路徑原字串照交、相對路徑 `path.resolve`」(`coreBundle.js:64856`)。一律 `path.resolve` 會把絕對路徑之 `..` 字面正規化(POSIX 含符號連結時與檔案系統之解析不同)、Windows 斜線改向,故比照用戶端只解析相對路徑(外審 terra F3;變異 M8 由「絕對路徑原字串照交」案抓到)。
- **遷移使錯誤分類改變**:`errClassify` 規則不變,但輸入由 Playwright 原訊息改為固定詞彙,原本命中 `Target … closed` 之「瀏覽器啟動即結束」由 `CHROME_NOT_OPEN`/`after_recovery` 變為 `UNKNOWN`/`never`。改錯誤訊息來源時,逐條比對分類規則之正則對新舊訊息之命中(外審 terra F4)。
- **dist 之驗證**:舊 `dist` 仍 `require("playwright")`(雙引號;以單引號 grep 會得 0 而誤判);以副本並指定 cwd 執行 `toolg/gDistRollup.mjs` 建出後,`createRequire` 載入 dist 正式入口,與測試同一份 `w-playwright`(同解析路徑即同模組實例)之 `setBrowserTypeForTest` 對 dist 亦生效,可不啟動瀏覽器驗接線。
- **真瀏覽器 e2e 之清理**:`DELETE /chrome` 失敗被吞掉再 `server.stop()` 會留下 Chrome;以 `WScreenctl({ chromeManager })` 傳入測試持有之實例,`after` 先 `shutdown()`(排空佇列並等關閉)再停服務。事後讀錯誤次數放 `after`(以「嘗試過啟動」為條件),末案可能因 `before` 失敗而不執行(外審 terra F5、F6)。
- **錯誤字樣改為固定詞彙**:w-playwright 不把 Playwright 原錯誤附在對外錯誤上(只交 `funLog`);本套件不傳 `funLog`,服務端 console 與 HTTP `error` 皆只見 `browser launch failed` 等。`errClassify` 之 `/timeout|timed?\s?out/` 仍把 `browser launch timed out` 判為 `TIMEOUT`。
- **`npm pack` 檔數**:`.npmignore` 已移除(`ebd0010`),打包含 `test/`、`docs/`;舊 state 之「26 檔」已過時。

## 預設全套不開有頭／安裝版瀏覽器、不外連(2026-12-04 sc859;規則見 rulebook〈PW-06〉)

- **「預設不做」要在 `before` 第一步擋**:`momo.e2e` 之 `this.skip()` 放在讀錯誤密碼次數、起服務之前;開關只認恰為 `'1'`.變數名避開 `SCREENCTL_` 前綴(測試之清環境會刪掉).
- **靠產品判定「不會啟動」之案也要裝替身**:`chromeManager` 之「shutdown 後 open 被拒」原本沒有替身,判定一旦退化就會啟動安裝版 Chrome;裝 `setBrowserTypeForTest` 並斷言啟動 0 次,拿掉判定之變異只讓該案轉紅.
- **修前紅之安全作法**:以「替身預載＋守門」跑**原版** `momo.e2e`,4 案全過,替身記到 `channel:'chrome'`、`headless:false`、`goto` 外部網址——不啟動任何瀏覽器即證明原本預設會做什麼.
- **守門掛法**:`--import=./test/tools/launchGuard.mjs`;跑全套以環境變數 `npm_config_node_options` 傳,只進 npm script 內之行程(mocha、worker、`node g.mjs` 子行程皆繼承),不影響 npm 本身.
- **守門實作之陷阱**:①攔子行程掛在 `ChildProcess.prototype.spawn`(`spawn`／`exec`／`execFile`／`fork` 皆經此),不包 `execFile` 本身——它有 `util.promisify.custom`,包錯會改變回傳形狀;同步版另包並 `syncBuiltinESMExports()`.②攔 `net.Socket.prototype.connect` 要**同步拋錯**;回傳一個沒連線的 socket 時,`tls.connect` 後續 `setServername` 因無 handle 拋出無關之 `TypeError`.
- **瀏覽器自身之網路 node 攔不到**:放行之 headless shell 另加 `--host-resolver-rules` 與 `--log-net-log`.net-log 對 `about:blank` 沒有任何網址,「0 筆」不能直接當證據,須以正向對照(連本機網址與 `.invalid` 網址)確認記得到.
- **npm 12 之 `npm pack --json`** 回傳以套件名為鍵之物件(非陣列).
- **匯出形狀**:`src/WScreenctl.mjs` 具名＋預設匯出並存,UMD 之 `require()` 取得物件(函式在 `.default`);純 Node `import X from 'w-screenctl'` 亦為物件.首次發布起即如此,當輪未改(sc860 已改,見下節).

## 套件匯出形狀(2026-12-04 sc860;規則見 rulebook〈EXP-01〉)

- **rollup `exports:'auto'` 之結果由入口之匯出決定**:只有預設匯出 → UMD 為 `module.exports=factory(...)`(`require` 得函式);多一個具名匯出 → `factory(exports,...)`(得 `{ default, … }` 物件).建置警告「using named and default exports together」即此訊號,不可忽略.
- **只改 src 不夠**:`main` 指向 `dist/`,須重建 dist;守門測試因此分兩層(原始碼入口之匯出鍵＋ dist 主入口之 `require`／`import`),只改一邊的變異各只由一層抓到.
- **舊版 `import { errResponse } from 'w-screenctl'` 在純 Node 本就 `SyntaxError`**(cjs-module-lexer 讀不出 UMD 之具名匯出);只有 `require(...).errResponse` 與 `.default.errResponse` 走得通.寫〈Breaking changes〉前先實測,不照推想列.
- **乾淨目錄驗包須防向上解析**:乾淨目錄若位於本庫樹下(`./tmp/`),缺相依會悄悄解析到本庫之 `node_modules`;以 `--import` 掛 `module.registerHooks` 守門(解析到沙箱外即拋),並以「本庫才有之套件(`mocha`)須被擋」做正向對照.安裝用 `npm install <tgz> --offline`(快取足夠即不對外).
- **Playwright 預設停用清單隨版本改變**:1.65.1 之清單不含 `Translate`(舊版含),README 不寫版號與項數,`Translate` 一律由本套件自給(rulebook PW-02).

## 自寫通用函式改用 wsemi 與六項缺陷(2026-12-14 sc1034;規則見 rulebook〈一之六〉)

- **先探測 wsemi 函式之語意,再動 src**:`chkValue` 之 `'port'`／`'listenPort'`(後者收 0)、`execCli` 永不拋錯而回 `{ ok, error }`(`error` 形如 `TIMEOUT after Ns`／`Exit code N`／`Signal: X`／`ENOENT: …`,只供人讀;種類讀 `failReason`、`errorCode`,見〈失敗種類鍵與 user data 夾〉)、`pmTimeout` 之訊息 `<label> timeout[<N>ms]` 與 `code='TIMEOUT'`、`getErrorMessage` 對空 `Error` 回空字串、`maskDiagText` 之涵蓋範圍(原文、單層與兩層 JSON 跳脫、`%xx` 十六進位大小寫不拘)與 20000 字元截斷、`cache().getProxy` 會快取 `null` 之回傳值.以 `tmp` 之探針先印出實際輸出,再依之寫測試與 src;其中數項與直覺不同(`chkValue` 收 `'1e4'`、`'+5'`、`'5.0'`;`getProxy` 快取 `null`)已記入 README 之行為差異表.
- **`getProxy` 之 `fun` 回 `null` 會被快取 30 秒**:`/health` 之 `getMemoryInfo()` 取不到時回 `null`,若直接當回傳值會把「取不到」快取 30 秒;改於 `fun` 內 `throw`(wsemi 對 reject 不快取),由處理器 `.catch(() => null)` 收斂為 `memory: null`.測試以替身後端分別驗 `null`、拋錯與並行共用同一次失敗.
- **w-playwright 把任何啟動失敗改寫為 `E_LAUNCH`(訊息 `browser launch failed`)**,`E_LAUNCH_TIMEOUT` 只在其自己之逾時出現;故假造「帶 `E_LAUNCH_TIMEOUT` 之 Error 穿過 w-playwright」之測試前提不成立(探針 `probeLaunchErr` 實測).`_launch` 判本層逾時改看 `err.code === 'TIMEOUT'`(`pmTimeout` 之標記),w-playwright 之失敗不帶該標記,不會被誤判;SC7 與 SC8 之鑑別力由「覆寫 `_withDeadline` 回帶 `TIMEOUT` 標籤之錯誤」之案承擔,`E_LAUNCH` 之案只證明行為保持.
- **逾時之判定不得取自文字**:舊寫法以訊息是否含 `timeout` 判逾時,打字內容含 "timeout" 之 `/keyboard/type` 失敗會被誤判為逾時(`retry: after_1s`).改為只看 `execCli` 之逾時結果(當時 wsemi 無種類鍵,以 `error` 起首判定;2026-12-23 起改讀 `failReason`)→ 固定詞彙 `<prog> timeout`、`code='TIMEOUT'`;`errClassify` 先看 `err.code`,文字比對只留給外部(Playwright)之逾時.測試以「含 timeout 字樣之輸入＋一般失敗」(不是逾時)與「真逾時但引數與輸出皆無 timeout 字樣」(仍是逾時)兩個方向各測一次.
- **Linux 後端以假 xdotool 做真 HTTP 測試**:`test/tools/fakeBin.mjs` 把 node 執行檔複製成 `xdotool`(Windows 為 `.exe`)放在 `test/_tmp/<案>/bin/`,PATH 前置該夾,並以 `NODE_OPTIONS=--require=fakeBinPreload.cjs` 使它依 `cfg.json` 記錄呼叫(`calls.jsonl`)後結束(可設失敗、永不結束、每字耗時);`restore()` 還原環境變數.用真 `execCli`,故涵蓋「逾時終止行程樹、ENOENT(PATH 內找不到)、`env` 傳遞」之真實行為.本輪未以假執行檔取代 ImageMagick 之 `import`,截圖路徑只以 `execCli` 替身驗.PATH 前置使本機若有真 `xdotool` 亦不會被呼叫(呼叫紀錄為證);測試不送真鍵盤滑鼠、不開視窗.
- **`resolvePort` 之優先序陷阱**:環境變數合法時,被它蓋掉之選項不檢查(維持「環境變數 > 選項」之既有語意);測「選項無效」時須把環境變數設為未給(`undefined`／`''`),否則有效之環境變數蓋掉選項而測不到(首輪 `unit-port` 之 false／0／NaN 案即因此鑑別力為零).
- **`process.exit` 之測試**:`gracefulShutdown()` 終點為 `process.exit(0)`,測試以 stub 記錄呼叫並在 `finally` 還原;每個 `WScreenctl` 實例對 `process` 掛 SIGTERM／SIGINT 之 `once` 監聽(既有行為,`stop()` 不移除);`api-shutdown` 逐案啟動不同埠之實例(8784~8789),全套輸出無 `MaxListenersExceededWarning`.
- **eslint**(`.eslintrc.js`,`standard` 加 `object-curly-newline` 等)對測試檔之新增程式需 0 新增錯誤:`Object.defineProperty(o, 'x', { get() { … } })`、`{ close: async () => { … } }` 這類「大括號內含多行函式」之寫法須展開為多行物件;`chromeManager.test.mjs` 既有 10 處 `brace-style` 錯誤(HEAD 即有)未動.對照基準以 `git show HEAD:<檔> | eslint --stdin --stdin-filename <檔>` 取得,不動工作樹.
- **變異批次之存活者逐項補案（2026-12-14,sampled 200/489,殺 162、活 31、逾時 7）**:存活者依性質分三類處置——①補測試:邊界字元(`0x20`／`0x7E`／`0x1F`／`0x7F` 切段)、機密長度恰 8、捲動四方向之按鈕對照(`right` 不得落入預設 5)、非 `EEXIST` 之 token 寫檔失敗(須帶實際原因與路徑,不得謊稱他行程已建立)、函式作為 reject 值與既有 `chromeState` 不覆寫、`redact: []` 時不經 `maskDiagText`(30000 字元之行不被截斷);②等價:`failure(prog, undefined)` 與 `failure(prog, null)` 同輸出、`getProxy` 對 `inputs` 缺省即 `[]`、被吞掉之 `label` 只進訊息、以預設 5 取代 `down: 5` 之對照鍵;③工具誤判:見下條.
- **「判逾時看 code 不看文字」須兩個方向各一案**:`code='TIMEOUT'` 而訊息無 `timeout` 字樣(須視為本層逾時並清理),與訊息含 `timeout` 而 `code` 非 `TIMEOUT`(須不進清理);只測一個方向,「改回依文字判定」之變異必有一方存活.經真實 `open()` 造不出後者(w-playwright 把啟動失敗一律改寫為 `E_LAUNCH`),故覆寫 `_withDeadline` 直接餵錯誤.
- **多案共用之守門逾時 × 案數須小於變異之單案時限**:`api-port` 以子行程跑 `g.mjs` 驗拒啟,守門 20 秒 × 3 案超過 mutcheck 每變異時限(約基準之 3 倍,45～46 秒),變異讓子行程不退出時整檔逾時而判「逾時」(不算殺);守門降為 10 秒(真實拒啟約 0.6 秒)後被殺.
- **清理寬限以 `node:test` 之 mock timers 驅動**:`waitCleanupGrace`(`pmTimeout` 30 秒)在 `_closeInternal` 與 `_launch` 兩處;`mock.timers.enable({ apis: ['setTimeout'] })` 後 `tick(5000)` 使關閉期限逾時、再以「底層結束」或 `tick(29999)`＋`tick(1)` 驗放行時點;`_launch` 一側須等 `open()` 走到覆寫之 `_withDeadline`(經 wpw 之環境檢查為真實非同步)才可 `tick`,以真實時間輪詢旗標(`Date` 與 `setImmediate` 不受 mock),而非固定次數之 `setImmediate`;只在覆寫之 `_withDeadline` 內才啟用 mock,以免涵蓋 wpw 之內部計時器.失敗時未 `reset` 之 mock 會使 mocha 不退出,`afterEach` 一律 `mock.timers.reset()`.
- **mutcheck 之工作者崩潰可被判成「存活」**:變異使未處理之 rejection 在測試檔結束後才發生(M002:`evaluate` 之 `await pmTimeout` 去掉 `await`),mocha parallel 之工作者崩潰、報告遺失,工具判「存活」;該檔單獨以 `--test-files` 重跑即被殺.回報時如實寫為工具誤判並附單檔重跑之結果,不當作測試缺口,也不隱瞞.
- **維持不改之範圍**(本輪明示):`persistToken`(SC14)、`isLoopbackHost`(SC15)、`checkBearer` 之 `timingSafeEqual`(SC16)、SC17～SC28;`WScreenctl.mjs:91`(Joi 失敗之 `err.message`)與 `chromeManager.mjs` 之 `err.message` 6 處不屬 SC5 所列,維持(皆為 Error 物件,見 rulebook ERR-01 之「未套」欄).

## 失敗種類鍵與 user data 夾(2026-12-23 sc1499;規則見 rulebook〈BKL-01〉〈UDD-01〉〈UDD-02〉)

- **測試替身先對真函式取形狀**:以真 `execCli` 各失敗一次(不存在、離開碼、逾時、引數含 NUL、驗證不過、輸出截斷),把 `failReason`、`errorCode`、`code`、`error` 印出後才寫替身;種類由各案明給,替身內不以文字推導,否則等於把舊的文字比對搬進測試.Windows 上以訊號結束者得 `exit` 而非 `signal`.
- **驗「只看種類鍵」要讓文字與種類故意不符**:文字吻合時,改回文字比對之寫法也會過.判準表每格以「真實文字、舊前綴 `TIMEOUT after`、舊前綴 `ENOENT`」三種文字各測一次.
- **字面有效之路徑仍會在建夾時失敗,且 Node 訊息含絕對路徑**:`EEXIST`(既有檔案)、`ENOTDIR`(上層為檔案)之 `message` 帶完整路徑並原樣進 HTTP `error`.入口檢查擋不住此類值,須在 `mkdirSync` 處改固定訊息;HTTP 回應與 console 兩個出口都要斷言.
- **純空白路徑在 Windows 之陷阱**:`mkdirSync('   ')` 會真的建出名為空白之資料夾;測試清理這種夾只用非遞迴之 `rmdirSync`(夾應為空),不用遞迴刪除:尾端空白在部分 API 會被去掉而指到上層夾.
- **檢查放在副作用之前,並寫明哪些路徑不檢查**:`replace` 原本先關閉使用中之 Chrome,才在啟動時發現夾無效;移到關閉之前後,沿用既有 Chrome 之路徑不使用此夾,故不檢查(行為不變,有案釘住).
- **排測試鎖可能等數十分鐘,在工作樹等會擋住改碼**:基準與修前紅改在 `./tmp/<案>/…/w-screenctl/` 之副本跑(資料夾同名,仍受同一套件之鎖約束;`node_modules` 向上解析到本庫).mocha 以本庫之 `node_modules/mocha/bin/mocha.js` 直接起,不用 `npx`(副本內無此套件,會轉而連網安裝).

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

## 停止程序、逐鍵放開與紀錄之路徑(2026-12-25;規則見 rulebook_server LANE-01、LIMIT-01 與 rulebook AUD-03)

- **替換 `process.exit` 之案,還原前須等停止程序結束**:案子於斷言失敗時先還原真函式,而 `gracefulShutdown()` 仍在等被扣住之操作,之後即以真的 `process.exit(0)` 結束測試行程:沒有失敗摘要、離開碼 0,其後各案也沒跑.`finally` 內先放開被扣住之操作,再 `await` 停止程序,最後才還原(`api-lanes` 之 `withExit`).`api-shutdown` 每案皆先等停止程序結束才斷言,沒有此問題(以使其失敗之複本驗過).判通過一律看摘要行與案數,不只看離開碼.
- **停止程序之測試須能控制 Chrome 何時關完**:替身之 `shutdown()` 立即完成時,「先停名額」與「關完 Chrome 才停名額」兩種寫法之結果相同,測不出差別;改由案內放行,於放行之前斷言等候者與新送者皆已得 503.
- **名額之歸屬以一張表驅動逐條驗**:只驗「同類不同時執行」者,某條路由改掛別類、或自成一類,測試照綠.每條各驗兩向:占滿自己之類須等候,占滿其他四類須照常執行;表另與實際註冊之路由核對,漏列即紅.
- **多步之補做須知道自己何時過期**:補做由一次送出改為逐鍵依序後,滿時限時可能還有鍵沒送;名額已讓出,之後再送出之放開會鬆開下一個操作剛按下之鍵.故 `setRelease` 之函數收到 `isOver()`,每一步之前看.
- **記錄用替身須與上游之失敗方式一致**:`keyboard.up` 對不認得之鍵名會拋錯,替身若一律成功,「遇第一個失敗即停」與「沒有按下之鍵不送 keyup」都驗不出來.替身之各鍵由案內明給,不在替身內重寫切法.
- **請求目標無法解析時,`request.path` 為請求行之原文**(如帶帳密或查詢字串之完整網址),不是空字串;紀錄、日誌要用它者須先判斷是否以 `/` 開頭.以 `/` 開頭者 hapi 已去除查詢字串,仍一律再截斷一次,不依賴此行為.

## 外審發現之修正:輪替、Chrome 之關閉、鍵名、設定(2026-12-28 sc1776;規則見 rulebook AUD-05、CHR-01、KEY-02、BKL-04、CFG-04、SIG-01)

- **多步之改名要能整批還原,刪除一律放最後**:先刪最舊一份再後移者,只要後面有一步反覆失敗,每次重試就多刪一份.作法為只改名不刪,記下 `[原名, 新名]`,失敗依相反次序改回,全部成功才刪除.改回本身也可能失敗(占用者同時擋住兩個方向),故未改回者留著,下一次寫入先改回.
- **驗這類函數用記憶體 `fs` 替身,逐一使每個步驟失敗**:先跑一次成功之輪替計出步驟數,再對每一步各試「失敗一次」與「持續失敗」,每次寫入後比對全部檔名與內容.只驗「改名失敗」一種,看不出刪除放錯位置.
- **瀏覽器之 `close` 事件可能早於 `close()` 完成**:以事件判斷異常結束者,須另有「本層正在關閉」之旗標,且旗標放在 `finally` 清除;關閉失敗之後再開啟之 Chrome 才會照常偵測.
- **排隊中之操作要在輪到時重查前提**:入口查過 `shuttingDown` 不夠,排隊期間可能已開始停止;`replace` 關閉舊 Chrome 最長 10 秒,其後也要再查一次.
- **行程層級之監聽要用具名函數,並與伺服器之啟停成對**:匿名函數掛在 `process` 上移除不掉;`onPostStart` 只在真的啟動時觸發(已啟動者再呼叫 `start()` 不觸發),故不會重複掛.啟動失敗者不會觸發 `onPostStart`,須另有案子釘住「沒有留下監聽」.
- **鍵名之判定集中一處,並與文件之表互相核對**:兩平台之工具各認各的鍵名,原樣交出會變成同一鍵名在一個平台可用、在另一個平台回 500.測試直接讀 README 之鍵名表,與程式之別名表逐項比對,任一邊漏改即紅.xdotool 只認鍵名不認字元本身,標點須改為 `U<碼點>`.
- **以閘門扣住替身之案,須在 `afterEach` 放行**:斷言失敗時沒有放行,期限計時器仍在走,之後把錯誤算到同一行程之其他檔;本輪修前紅之第 49 項即此因.閘門於建立時登記,`afterEach` 一律放行並讓出一次事件迴圈.只放行不夠,見下節.
- **給 wsemi `maskDiagErr` 之前先取得文字**:對 `null` 與空訊息它回空字串,固定詞彙 `unknown error` 要自己補;檔案路徑不遮(跨套件規格〈診斷輸出與遮罩〉),但路徑內恰含 `token=` 字樣者,其後一段會被遮去.

## 案失敗後起了安裝版 Chrome(2026-12-28 sc1776b;規則見 rulebook PW-07)

- **成因**:修前紅時,`unit-chromeClose` 一案在放行閘門之前失敗,`afterEach` 還原了瀏覽器啟動之替身,但該案之 `open({ mode: 'replace' })` 仍在等舊 Chrome 關閉;等候到期後它繼續往下走,此時堆疊上已沒有替身,便以真的啟動器開出安裝版 Chrome.全綠時看不出來:每案都等到流程結束才還原替身.同樣寫法之六個測試檔都有此問題,不只出事之一檔.
- **三項疏漏**:①跑修前紅沒有掛攔子行程之守門,而套件內已有(PW-06);②背景指令之摘要已印出仍列為執行中,當成顯示問題,其實是測試行程因瀏覽器開著而沒有結束;③其後之測試排不進,當成 CPU 閘門在等,其實是該行程仍持有測試鎖.
- **判別法**:`setBrowserTypeForTest` 之類以堆疊或全域變數換入之替身,問一句「案在任一行失敗時,還有哪些非同步流程會在還原之後才讀到它」.有,就不能只靠逐案還原:底層另掛一個一律拒絕之替身,整個行程不卸除.
- **驗法**:在放行之前植入必敗之斷言,以攔子行程之守門執行,看守門記錄與底層替身之記錄各幾筆;對改前之測試檔須記到至少一筆,否則驗法本身無效.
- **摘要已印出而指令未結束**:先列該行程之子行程與測試鎖之持有者,再談其他原因.另一種成因是案內等待條件之迴圈沒有上限(`while (!done) await …`):案逾時後它仍在轉,行程不結束.等待一律有上限,等不到即以斷言失敗(`api-shutdown` 之 `waitExit`);變異檢查列為非同步逾時者,先查是不是這種迴圈.
- **修前紅、逐條改回、變異檢查都是「刻意讓測試失敗」**,走到之路徑與全綠時不同,一律掛守門;全綠時守門為 0 不代表紅時也為 0.
- **`next()` 直接呼叫真的啟動器,不經下層之替身**(w-playwright 之設計),故底層替身擋不住案內以 `next()` 轉呼叫者;這種案須自行限定為受管之 headless shell.

## 外審發現之修正:關閉之成敗、清理舊紀錄、多實例結束(2026-12-29 sc1844;規則見 rulebook CHR-01、AUD-05、SIG-01、KEY-02)

- **「已關閉」要看第一次 `close()` 之 promise,不看 `isClosed()`,也不能再呼叫一次 `close()` 來確認**:Playwright 之 context 於 `close()` 一開始 `isClosed()` 即為 true,再次呼叫立即返回.故未關完者把那一個 promise 留著,下次關閉等同一個;丟掉它就再也問不出有沒有關完.
- **同一缺陷之另一站點在啟動側**:啟動逾時後晚到之 Chrome 由本套件自己關閉,關不掉時原本吞掉,之後之關閉回「本來就沒開」.掃描同形站點時搜的是「吞掉失敗之 `catch`」而不是「呼叫 `close` 之路由」,才找得到.
- **附帶之清理不得擋在主要工作之前**:刪舊備份排在寫紀錄之前,刪不掉就連那一筆一起丟;旗標又在動作之前就設好,失敗一次即不再試.次序改為先做主要工作,旗標只在全部成功後才設.
- **行程結束是整個行程之事,不是一個實例之事**:每個實例各自 `process.exit` 時,最先完成者會中斷其他實例之收尾.登記放在模組層,由最後一個完成者結束.
- **去重之複雜度不量時間**:以可計數之替身(累計內建陣列方法走訪之元素數)比對條數與走訪數之比,不受本機負載影響.
- **對拍之輸入不可只取自其中一方**:鍵名清單取自改後之模組時,改後漏掉之鍵名不會成為輸入,「0 處不同」照樣成立;植入一個「少一個鍵名」才發現.輸入取兩方之聯集,且每一組比對各植入一個差異,不只植一個.
- **修前紅跑在獨立複本**(改前之 `src` 加現行之測試):排測試鎖期間仍可改 `src`;複本須含測試會讀之檔(`README.md`、`package.json`),否則多出與修正無關之紅案.新模組之測試檔於修前載入即失敗,會使整次 mocha 中止,須另跑.
- **換成假計時器之案,推進前先等被測流程走到該計時器**:開啟 Chrome 之前之檢查以真實時間進行(另起行程),固定等幾個事件迴圈即推進者,啟動逾時先到而啟動尚未開始,案以[前提]不成立而紅.改等「已呼叫啟動器」之事件.
- **改了某項失敗之狀態碼,搜測試不可只搜路徑與代碼**:`api-failures` F9 以迴圈外之陣列比對兩個請求之狀態碼,搜 `closed: true` 找不到;受影響之測試檔全跑一次才現形.
- **lint 錯誤是否既有,以本輪之差異行號核對**(`git diff -U0`),不憑印象:計數替身改寫 `Array.prototype` 之一處曾被誤認為既有.`node:test` 之 `mock.method` 不收陣列原型,故照原寫法並就該列註明例外.
- **外審所指之相依缺陷先以現裝版重現**:鍵名未對應、單一字元未跳脫三條,於 `w-mousekey` 1.0.126 皆不成立;派工之說明仍寫待該套件處理.
- **全套偶發紅之用戶端逾時,以伺服端之失敗紀錄逐列比對紅與綠之執行,可推得卡在哪個請求**:各請求之伺服端時限不同(截圖與關閉 5 秒、啟動 20 秒),逾時者必留一列;紅之那次沒有多出任何一列,故卡住的是啟動.測試用戶端之時限短於伺服端者,只看得到自己之逾時文字,看不出原因.

## 外審發現之修正:停止時之殘留關閉、清理之補試、陸續登記之實例(2026-12-30 fb1927;規則見 rulebook CHR-01、AUD-05、SIG-01)

- **「使用中」與「尚未關完」是兩個狀態,停止只看前者就漏掉後者**:關閉逾時後 `isOpen()` 已為 false,而第一次 `close()` 之 promise 仍在等;停止程序須兩者都看.搜同形站點時搜 `isOpen()` 之每一處,逐處問「`closeP` 還在時該怎麼做」.
- **多一段等候,就要重算整體時限**:停止時再等 35 秒,加上排隊與停止伺服器之 10 秒會超過單一實例收尾之 60 秒.作法是從停止開始起算一個總額(45 秒),排隊已用去者扣除;剩餘為 0 時仍看一次是否已有結果,不直接當成失敗.
- **剩餘時限以 `performance.now()` 計**:`Date.now()` 會隨系統時鐘調整,撥回時多等,撥前時不等.
- **`Promise.all` 有一個失敗即返回,其餘仍在進行**:要「都有結果才判定」用 `Promise.allSettled`,再以第一個失敗者之原因拒絕.合併關閉、合併清理之處皆屬此類.
- **「這次要不要清理」不能只存在於單次呼叫之區域變數**:輪替成功後緊接之寫入失敗會提早返回,清理就此略過;記在實例上,做過才清除.只試一次而不在每筆寫入重試,是為了不讓刪不掉之舊檔拖慢每一筆紀錄.
- **收尾清單於等待之後要再取一次**:先取一份快照再等 60 秒,其間才登記者會被 `process.exit` 中斷.重取須另有輪數上限,否則不斷登記者使行程不結束.
- **mocha 內以 `mock.method(performance, 'now')` 換時刻**:wsemi 之逾時只用 `setTimeout`,不讀 `performance.now()`,兩者可分別控制;計時器以 `mock.timers` 逐段推進.
- **負之時限交給 `pmTimeout` 會被當成無效輸入而立即拒絕**(訊息不是逾時):計算剩餘時限處一律夾至 0 以上並取整數.夾限之變異只改變警告有無,斷言須含「沒有警告」才測得到.
