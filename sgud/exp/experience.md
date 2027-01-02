# 累積經驗

本檔為執行工作時特有之累積經驗,留給後續之嘗試、執行與判斷,由agent自行編列、擴充與維護.過長時抽出舊者為`experience_<年月日>.md`,並於本檔註明何時抽出.

較早之章節於 2026-12-30 抽出至下列各檔(只搬移,標題與內容不變),需要時以項次或代號 Grep:

| 檔 | 內容 |
|---|---|
| `experience_security.md` | 〈預設安全化〉、〈操作紀錄與系統級開關〉、〈升 @hapi/hapi 21.4.13:Host 先行驗證之調適〉(SEC-14)、〈請求改由關卡負責、失敗分類、名額與時限〉(rulebook_server) |
| `experience_browser.md` | 〈改經 w-playwright 啟動 Chrome〉(PW-xx)、〈預設全套不開有頭／安裝版瀏覽器、不外連〉(PW-06)、〈失敗種類鍵與 user data 夾〉(BKL-01、UDD-01、UDD-02)、〈案失敗後起了安裝版 Chrome〉(PW-07) |
| `experience_plugin.md` | 外掛驅動:瀏覽器之實際行為、設計時踩到之處、測試之作法(PLG-xx) |

分冊依主題:新增之節寫入所屬分冊,不屬任一分冊者寫入本檔.

## 計時器相關測試(2026-10-30 tm-screenctl;規則見 rulebook〈TM-xx〉)

- **探測先於設計**:原以為「客戶端中途斷線,Hapi 會在斷線當下發 `response` 事件」,以 `tmp` 探測腳本實測為否——**請求本體已收完之斷線,Hapi 不發事件,`response` 要等 handler 完成才來**(Node 24 + @hapi/hapi 21.4.9).因此「已斷線」改由伺服器端 `socket.once('close')` 界定,不能拿 response 事件當斷線訊號.凡設計事件閘門,先用探測腳本印出事件的實際先後與時刻.
- **稽核紀錄的同步點=Hapi `response` 事件**:podium 同步、依註冊順序呼叫,稽核監聽器先註冊且同步 append,故測試端掛在其後的監聽器被呼叫時,檔案已是最終狀態(探測實測:tap 事件發生時 `lines` 已含該筆;404／成功預檢不寫、被拒預檢寫).「不該有」類斷言因此不需觀察窗.限制:若稽核寫入器日後改非同步,此同步點失效,須先在 src 加寫入完成回調.
- **子行程的紀錄檔用 `fs.watch` 等行數**(`test/tools/fileWait.mjs`):先建監看再檢查,看門狗逾時時若檔案其實已達標,訊息會註明「fs.watch 未通知」,以便辨識監看漏報.
- **`mock.timers` 只假造 `Date` 即可驗「耗時 ms」**:Hapi 以 `Date.now()` 記 `received`／`responded`,handler 以閘門停住、測試推進 250 ms 後放行 → `ms === 250`;socket 逾時、看門狗等真實計時器不受影響(看門狗須用模組載入時保存之 `setTimeout`).
- **`loadPreload` 的環境變數不可用 `SCREENCTL_` 開頭**:`api-security-g` 的 `cleanEnv` 與 `apiHarness.clearEnv` 會清掉 `SCREENCTL_*`,子行程(`node g.mjs`)就收不到負載;故不用 `SCREENCTL_`.
- **負載執行器來源與環境變數(2026-10-30 起)**:`test/tools/loadTrial.mjs`＋`loadPreload.mjs` 自 wsemi(≥1.9.33)`test/tools/` **兩檔同時整份複製**,不各自修改(原複製自 w-mousekey、環境變數 `LT_*`,已汰換);環境變數統一 `WSEMI_LT_LAG`／`WSEMI_LT_PROBE`／`WSEMI_LT_DIAG`,測試之清環境變數處只清 `SCREENCTL_*`／`PORT`／`CHROME_USER_DATA`,不會清掉 `WSEMI_LT_*`.升版時以 `cmp node_modules/wsemi/test/tools/loadTrial.mjs test/tools/loadTrial.mjs`(與 `loadPreload.mjs`)驗位元組全等.與舊版差異:不退出失敗鍵 `(mocha did not exit)`;`--run-max` 預設 900 秒(單次逾 15 分須明給 `--run-max 0` 或更大值);`--exit-grace` 即 `--hang-sec`.
- **`momo.e2e` 含於 `npm test` 的 glob**(`test/*.test.mjs`),會開有頭 Chrome 並連外網;跑全套前先確認桌面無人操作(`quser` 的閒置時間),否則排除該檔另跑.(2026-12-04 起預設略過,不必再排除,見下節.)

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

## 相對路徑之定案與暫存檔名(2027-01-01;規則見 rulebook_common UDD-03、rulebook_security SEC-13)

- **取得設定之時點不等於使用之時點**:`fdUserData` 於啟動時即檢測,但相對路徑直到 `/chrome/open` 才解析.查同類時,逐一問「這個值第一次真正碰到檔案系統是什麼時候,其間有沒有等待」.
- **請求所給之相對路徑以誰為準**:請求端看不到伺服器行程之工作目錄,只能依文件理解,故固定以啟動當時者為準;以「請求當時」為準者,結果隨伺服器內部何時切換而變.
- **排隊也是等待**:`ChromeManager.open()` 進佇列後才執行,轉換須在進佇列之前.測試以先占住佇列、送出第二次 `open`、切換工作目錄、再放行之順序重現.
- **自寫之暫存檔名會使可寫之長度變短**:目標檔名為 240 字元時,加上行程識別碼與隨機字即逾一段 255 字元而 `ENOENT`;`genTmpFilePath` 會截短前綴.

## 外審發現之修正:停止時之殘留關閉、清理之補試、陸續登記之實例(2026-12-30 fb1927;規則見 rulebook CHR-01、AUD-05、SIG-01)

- **「使用中」與「尚未關完」是兩個狀態,停止只看前者就漏掉後者**:關閉逾時後 `isOpen()` 已為 false,而第一次 `close()` 之 promise 仍在等;停止程序須兩者都看.搜同形站點時搜 `isOpen()` 之每一處,逐處問「`closeP` 還在時該怎麼做」.
- **多一段等候,就要重算整體時限**:停止時再等 35 秒,加上排隊與停止伺服器之 10 秒會超過單一實例收尾之 60 秒.作法是從停止開始起算一個總額(45 秒),排隊已用去者扣除;剩餘為 0 時仍看一次是否已有結果,不直接當成失敗.
- **剩餘時限以 `performance.now()` 計**:`Date.now()` 會隨系統時鐘調整,撥回時多等,撥前時不等.
- **`Promise.all` 有一個失敗即返回,其餘仍在進行**:要「都有結果才判定」用 `Promise.allSettled`,再以第一個失敗者之原因拒絕.合併關閉、合併清理之處皆屬此類.
- **「這次要不要清理」不能只存在於單次呼叫之區域變數**:輪替成功後緊接之寫入失敗會提早返回,清理就此略過;記在實例上,做過才清除.只試一次而不在每筆寫入重試,是為了不讓刪不掉之舊檔拖慢每一筆紀錄.
- **收尾清單於等待之後要再取一次**:先取一份快照再等 60 秒,其間才登記者會被 `process.exit` 中斷.重取須另有輪數上限,否則不斷登記者使行程不結束.
- **mocha 內以 `mock.method(performance, 'now')` 換時刻**:wsemi 之逾時只用 `setTimeout`,不讀 `performance.now()`,兩者可分別控制;計時器以 `mock.timers` 逐段推進.
- **負之時限交給 `pmTimeout` 會被當成無效輸入而立即拒絕**(訊息不是逾時):計算剩餘時限處一律夾至 0 以上並取整數.夾限之變異只改變警告有無,斷言須含「沒有警告」才測得到.
