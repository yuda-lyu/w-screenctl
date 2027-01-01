# 累積經驗:瀏覽器之啟動與 user data

本檔為 `experience.md` 之分冊(2026-12-30 起,只搬移),總說明與索引見該檔.內文之「本檔」「上節」「下表」等為拆分前之說法,所引之條號與節依索引找到所在之檔.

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

## 失敗種類鍵與 user data 夾(2026-12-23 sc1499;規則見 rulebook〈BKL-01〉〈UDD-01〉〈UDD-02〉)

- **測試替身先對真函式取形狀**:以真 `execCli` 各失敗一次(不存在、離開碼、逾時、引數含 NUL、驗證不過、輸出截斷),把 `failReason`、`errorCode`、`code`、`error` 印出後才寫替身;種類由各案明給,替身內不以文字推導,否則等於把舊的文字比對搬進測試.Windows 上以訊號結束者得 `exit` 而非 `signal`.
- **驗「只看種類鍵」要讓文字與種類故意不符**:文字吻合時,改回文字比對之寫法也會過.判準表每格以「真實文字、舊前綴 `TIMEOUT after`、舊前綴 `ENOENT`」三種文字各測一次.
- **字面有效之路徑仍會在建夾時失敗,且 Node 訊息含絕對路徑**:`EEXIST`(既有檔案)、`ENOTDIR`(上層為檔案)之 `message` 帶完整路徑並原樣進 HTTP `error`.入口檢查擋不住此類值,須在 `mkdirSync` 處改固定訊息;HTTP 回應與 console 兩個出口都要斷言.
- **純空白路徑在 Windows 之陷阱**:`mkdirSync('   ')` 會真的建出名為空白之資料夾;測試清理這種夾只用非遞迴之 `rmdirSync`(夾應為空),不用遞迴刪除:尾端空白在部分 API 會被去掉而指到上層夾.
- **檢查放在副作用之前,並寫明哪些路徑不檢查**:`replace` 原本先關閉使用中之 Chrome,才在啟動時發現夾無效;移到關閉之前後,沿用既有 Chrome 之路徑不使用此夾,故不檢查(行為不變,有案釘住).
- **排測試鎖可能等數十分鐘,在工作樹等會擋住改碼**:基準與修前紅改在 `./tmp/<案>/…/w-screenctl/` 之副本跑(資料夾同名,仍受同一套件之鎖約束;`node_modules` 向上解析到本庫).mocha 以本庫之 `node_modules/mocha/bin/mocha.js` 直接起,不用 `npx`(副本內無此套件,會轉而連網安裝).

## 案失敗後起了安裝版 Chrome(2026-12-28 sc1776b;規則見 rulebook PW-07)

- **成因**:修前紅時,`unit-chromeClose` 一案在放行閘門之前失敗,`afterEach` 還原了瀏覽器啟動之替身,但該案之 `open({ mode: 'replace' })` 仍在等舊 Chrome 關閉;等候到期後它繼續往下走,此時堆疊上已沒有替身,便以真的啟動器開出安裝版 Chrome.全綠時看不出來:每案都等到流程結束才還原替身.同樣寫法之六個測試檔都有此問題,不只出事之一檔.
- **三項疏漏**:①跑修前紅沒有掛攔子行程之守門,而套件內已有(PW-06);②背景指令之摘要已印出仍列為執行中,當成顯示問題,其實是測試行程因瀏覽器開著而沒有結束;③其後之測試排不進,當成 CPU 閘門在等,其實是該行程仍持有測試鎖.
- **判別法**:`setBrowserTypeForTest` 之類以堆疊或全域變數換入之替身,問一句「案在任一行失敗時,還有哪些非同步流程會在還原之後才讀到它」.有,就不能只靠逐案還原:底層另掛一個一律拒絕之替身,整個行程不卸除.
- **驗法**:在放行之前植入必敗之斷言,以攔子行程之守門執行,看守門記錄與底層替身之記錄各幾筆;對改前之測試檔須記到至少一筆,否則驗法本身無效.
- **摘要已印出而指令未結束**:先列該行程之子行程與測試鎖之持有者,再談其他原因.另一種成因是案內等待條件之迴圈沒有上限(`while (!done) await …`):案逾時後它仍在轉,行程不結束.等待一律有上限,等不到即以斷言失敗(`api-shutdown` 之 `waitExit`);變異檢查列為非同步逾時者,先查是不是這種迴圈.
- **修前紅、逐條改回、變異檢查都是「刻意讓測試失敗」**,走到之路徑與全綠時不同,一律掛守門;全綠時守門為 0 不代表紅時也為 0.
- **`next()` 直接呼叫真的啟動器,不經下層之替身**(w-playwright 之設計),故底層替身擋不住案內以 `next()` 轉呼叫者;這種案須自行限定為受管之 headless shell.
