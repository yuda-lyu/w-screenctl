# 現況(state)

只記現況、不寫過程(過程見 `sgud/exp/experience.md`);藍圖見 `sgud/rule/rulebook.md`(各分冊見其索引);歷輪之驗證紀錄見 `state_rounds_20261224.md`.最後更新:2027-01-03.`package.json` 版本 1.0.116;相依 `@hapi/hapi` ^21.4.15、`joi` ^18.3.2、`w-mousekey` ^1.0.129、`w-playwright` ^1.0.23、`w-serv-gate` ^1.0.8、`ws` ^8.23.4、`wsemi` ^1.9.138;**不依賴 `playwright`**.標[晚於 <版號>]者為該版之後之改動.

## 功能狀態

| 功能 | 狀態 | 規則帳本 | 測試檔 | 已知缺口/待辦 |
|---|---|---|---|---|
| Chrome 生命週期(`/chrome/open`、`GET/DELETE /chrome`)、頁面操作(截圖、導頁、evaluate、頁面級滑鼠鍵盤) | 完成;Chrome 已自行結束後 `DELETE /chrome` 回 `closed: false` 並保留 `lastError`,主動關閉與 replace 期間不記 `context closed unexpectedly`,停止開始後排隊中之開啟一律拒絕[晚於 1.0.111;破壞性,README〈Breaking changes(1.0.111 之後的版本起)〉];`DELETE /chrome` 只在確定關完時回成功,失敗或逾 35 秒未關完者回 500 `CLOSE_FAILED`,再次送出則繼續等同一次關閉[晚於 1.0.112;破壞性,README〈Breaking changes(1.0.112 之後的版本起)〉];停止時亦等先前尚未關完者(至多 35 秒,且不超過停止開始後 45 秒),replace 時前後兩個皆未關完者兩者都有結果才判定[晚於 1.0.114;破壞性,README〈Breaking changes(1.0.114 之後的版本起)〉] | LANE-01、LIMIT-01、CHR-01 | `chromeManager`、`unit-chromeClose`、`chromeRss`、`routeFactory`、`bootRoutes`、`api-lanes`、`api-failures`;`momo.e2e`(有頭＋外網,預設略過) | 關閉逾時或失敗之各情形只以替身驗,未以真 Chrome 重現;`CLOSE_FAILED` 之後 Chrome 行程是否仍在,由使用者於主機確認(本套件不主動結束該行程) |
| 請求之關卡(w-serv-gate):Host、Origin、token、功能開關與失敗之回覆由單一出口負責;20 條路由逐條宣告權限,沒有宣告者 403 `UNDECLARED`;自加路由經 `server.app.gate.route`;請求本體之後還有不合語法之內容者,回 400 而服務照常[晚於 1.0.108] | 完成[晚於 1.0.107];破壞性,README〈Breaking changes(1.0.107 之後的版本起)〉 | GATE-01、GATE-02 | `api-permissions`、`bootRoutes`、`api-security`、`api-security-g` | — |
| 失敗之分類與回覆:操作失敗回 4xx／5xx(不再 HTTP 200),`error` 為固定文字、不含例外原文(evaluate 腳本之錯誤例外);原文只在明示開啟 `logDetail` 或給 `funLog` 時進伺服端紀錄 | 完成[晚於 1.0.107];破壞性,同上 | FAIL-01 | `unit-failInfo`、`routeFactory`、`api-failures` | 所依賴之 Playwright、w-mousekey 文字須於升級時重查(帳本列表);w-mousekey 之鍵名錯誤沒有 `code`,只能比對文字開頭 |
| 同時執行與等候:五類名額,等候數與等候時間有上限(`maxConcurrent` 10、`maxQueue` 50、`queueTimeoutMs` 60000);停止程序一開始即停止全部名額,關閉 Chrome 期間不再開始任何操作 | 完成[晚於 1.0.107] | LANE-01、OPT-01 | `unit-genLane`、`api-lanes` | 停止時執行中者至多再等 10 秒,不能設定 |
| 各操作之整體時限,到期 504;頁面拖曳與組合鍵於失敗或到期時補做放開(組合鍵依所送之 `keys` 逐鍵放開) | 完成[晚於 1.0.107] | LIMIT-01 | `unit-genLane`、`unit-splitKeys`、`api-lanes`、`unit-bkLinux` | 到期只表示不再等待,已送出之動作無法收回;系統級操作由外部程式執行,`w-mousekey` 未給時限,本套件無法終止它;系統級之拖曳與組合鍵無從補做放開;組合鍵之補做放開,自動測試以等價之記錄替身驗;另以 playwright-core 之鍵盤類別(不起瀏覽器)核對過一次,現行之逐鍵放開未以真瀏覽器實測 |
| Chrome 啟動經 w-playwright(唯一啟動點 `chromeManager._launch` → `wpw.launchChromiumPersistent`;命令列恰一個 `--disable-features`=Playwright 預設＋`AutofillAiWalletPrivatePasses`＋`Translate`;錯誤為 w-playwright 固定詞彙) | 完成(2026-11-13,pm-sc;含外審 terra 修正);以替身、headless shell 與副本建置之 dist 冒煙驗證接線,**真 Chrome(有頭)未驗** | PW-01～PW-05 | `unit-chromeLaunch`(16)、`api-chromeLaunch`(7,其一真啟動 headless shell);`momo.e2e`(`before` 起一次、`after` 以 `ChromeManager.shutdown` 關閉、Windows 錯誤密碼次數前後比對;未跑) | 待主控於守門監看下以 `WSCREENCTL_E2E_REAL=1` 跑 `momo.e2e`(真 Chrome 有頭,增量須 0);`E_PW_VERSION`、`E_LOGON_GUARD`、本套件 20 秒期限三格未測;登入守門佇列與本套件期限之交錯為已知限制(帳本 PW-03);`momo.e2e` 檔名未依 `e2e-` 前綴、預設埠 8080(既有,未改);`api-chromeLaunch` PW-04 於全套並行時偶發紅(2026-12-29,7 次中 1 次;單檔連跑 10 次為 0):真啟動逾 10 秒,而測試用戶端只等 10 秒、本套件之啟動時限為 20 秒 |
| 預設全套不開有頭／安裝版瀏覽器、不外連 | 完成(2026-12-04,sc859):`momo.e2e` 改 `WSCREENCTL_E2E_REAL=1` 明示開啟;`chromeManager` 之 shutdown 案裝替身;驗證工具 `test/tools/launchGuard.mjs`(攔截＋紀錄＋彙總)與 `launchGuardSelftest.mjs`(預設測試不載入).案失敗、逾時或提前結束後仍在跑之流程亦不會走到真的啟動器:測試一律掛 `test/tools/denyBrowser.mjs` 之底層替身,整個行程不卸除 | PW-05、PW-06、PW-07 | `momo.e2e`、`chromeManager`、`unit-denyBrowser` | 守門只攔 node 行程所起之子行程與連線(瀏覽器自身以 host-resolver-rules 與 net-log 處理);守門非預設掛載,新增測試後須照 PW-06 之指令再驗一次 |
| 外掛驅動(`driver: 'plugin'`):使用者在自己之瀏覽器安裝外掛並按下允許後,同一套 `/chrome/*` 由外掛操作該分頁;連線端點 `GET /plugin`,配對碼互證,一次一個分頁,中斷 60 秒內續行;外掛由 `exportPlugin`(`w-screenctl/src/exportPlugin.mjs`)或 `g.mjs --export-plugin` 匯出 | 完成[晚於 1.0.116;`driver` 未給者行為不變,只有 `GET /chrome` 多 `driver` 鍵];外掛殼只有 Chromium 系(Chrome、Edge) | PLG-01～PLG-12、SEC-16、AUD-10 | `unit-pluginProtocol`、`unit-pluginPage`、`unit-pluginManager`、`unit-pluginExport`、`unit-pluginControl`、`unit-pluginDriver`、`api-plugin`;容器內:`e2e-plugin` 與 `test/tools/` 之四支實測腳本 | Firefox 之外掛殼未做(核心以假殼驗過不依賴 `chrome.debugger`);只在容器之 Chromium 156 驗過,真 Chrome、Edge 與未封裝載入之實際步驟未驗;macOS 之編輯快捷鍵只與 playwright-core 之對照表比對,未實測;426 沒有附 `Upgrade` 標頭(回饋 #34) |
| 系統級 `/screenshot`、`/mouse/*`、`/keyboard/*`(Windows: w-mousekey/AHK;Linux: xdotool+ImageMagick) | 完成;維持開啟,受 token 保護.`/keyboard/key` 之鍵名於進後端之前判定,兩平台同一份,不認得者 400 `VALIDATION`[晚於 1.0.111;破壞性] | SEC-07、KEY-02 | `keyAlias`、`unit-bkWin`、`api-failures`;關卡由 `api-security`、`api-permissions` 驗(替身,不實際操作桌面) | 真實鍵鼠之實際動作未測;Windows 之 `/keyboard/type` 對 `\r\n` 送出幾次 Enter 由 AHK 決定,未實測(只驗整段原樣交給 w-mousekey) |
| 預設只綁本機 | 完成 | SEC-01 | `unit-security`、`api-security` R01、`api-security-g` | — |
| Bearer token(定時比較,由 w-serv-gate 負責)、`/health` 免 token、未註冊路徑 | 完成 | SEC-02/03、GATE-01 | `api-security` R02~R04、`api-permissions` P1～P4 | 未註冊路徑與預檢走 Hapi 特殊路由,無 token 時回 404 而非 401(無 handler 執行,已鎖定於測試) |
| token 來源/自動產生/token 檔;選項 `tokenFile`、`auditLogFile` 給了而無效即 `SCREENCTL_CONFIG` 拒啟 | 完成(後者晚於 1.0.107;破壞性,README 已載) | SEC-09/11 | `unit-security`、`api-security` R09/R11、`api-security-g` | POSIX 0600 僅在 POSIX 驗(本機 Windows 測試略過 2 條);Windows 依資料夾 ACL(已載於 README/SECURITY) |
| CORS 預設關、Origin 白名單、Host 檢查(判定由關卡負責;格式不合、重複、與請求行之主機不同者一律 403 `FORBIDDEN_HOST` 並記一筆,不論綁定位址) | 完成;`allowedOrigins`、`allowedHosts` 為空字串、純空白或元素皆為空白之陣列視為未給(改用環境變數),空陣列為明確不追加;元素無效之拒啟訊息指出來源之名稱與位置,不含所給之值[晚於 1.0.111;破壞性] | SEC-04/05/06/14 | `unit-security`、`api-security` R05/R06/R10、`api-security-g`、`api-audit`、`api-permissions` P5～P7 | 非迴路綁定且未設 `allowedHosts` 時不限主機名稱(刻意);該設定以關卡掛在本機位址驗,不實際對外監聽 |
| 請求目標不含路徑(含 `OPTIONS *`)或無法解析者回 400 `BAD_REQUEST`(Host、Origin 判定之後;不論方法與有無 token),並寫一筆操作紀錄(`path` 分別為空字串、`*`、`<invalid>`,不記原文) | 完成(代碼與文字於 1.0.107 之後改變,README 已載) | SEC-15、AUD-03、AUD-04 | `api-permissions` P5、P7、〈AUD-03〉、`unit-audit`、`api-security-g` R15/A03 | — |
| `/chrome/evaluate` 預設關 | 完成(403 `EVALUATE_DISABLED`) | SEC-07 | `api-security` R07、`api-security-g`、`api-permissions` P3 | — |
| 非迴路綁定須 token 才啟動 | 完成 | SEC-08 | `unit-security`、`api-security` R08、`api-security-g` | 「非迴路 + token 實際綁定」不在測試實跑(Windows 防火牆對話框風險),僅 unit 覆蓋 |
| 操作紀錄(預設開):每次控制動作與被拒絕請求各一行 JSONL,參數摘要不含機敏內容,具名鍵依 `keyAlias` 之別名表原樣記下;調降保留份數後刪不掉之舊檔不影響紀錄,只警告一次,下次輪替再試[上兩項晚於 1.0.112],輪替後緊接之寫入失敗者於下一筆寫入成功後再試[晚於 1.0.114];`status` 為實際狀態碼(沒有送出回覆者 499),失敗皆有 `code`;輪替要嘛全部完成,要嘛檔案與名稱全部回到輪替之前(中途失敗不減少既有備份);既有之各輪替檔同樣收緊為 0600[末兩項晚於 1.0.111] | 完成 | AUD-01~05、AUD-07 | `unit-audit`、`unit-auditRotate`、`api-audit`、`api-security-g`、`api-failures`、`api-lanes` | 紀錄檔 0600/目錄 0700 之實檔僅在 POSIX 驗(本機 Windows 略過,收緊之邏輯以 `fs` 替身驗);輪替失敗時丟棄新紀錄(維持有界);行程於輪替中途被終止者不還原,殘留之暫存檔於下一次輪替清除;非防竄改;來源 IP 為 socket 位址(不信 `X-Forwarded-For`) |
| 系統級端點可關閉(`enableSystem`／`SCREENCTL_ENABLE_SYSTEM=0`／`--no-system`) | 完成;預設開(與 run01 一致) | AUD-06 | `api-audit`、`unit-audit`、`api-security-g` | 真實滑鼠鍵盤動作不在測試中實跑(替身驗證) |
| `g.mjs` 旗標(`--host --token-file --evaluate --allow-origin --allow-host --no-system --no-audit-log --audit-log-file --log-detail --help`) | 完成;刻意無 `--token` | SEC-11、AUD-05/06、OPT-01 | `api-security-g` | — |
| `service/`(systemd、工作排程) | 已改為本機綁定 + token 由檔案/環境變數 | — | 無自動測試(設定檔) | 未於真實 systemd/排程器實跑 |
| README(安全預設、Upgrade Notes)、`SECURITY.md`、JSDoc | 完成 | — | — | `docs/`、`dist/` 由發布流程重建(未於本輪更新) |
| 套件匯出形狀:入口只有預設匯出,`require('w-screenctl')`／純 Node `import` 直接得啟動函式(破壞性:移除具名匯出 `errResponse`) | 完成(2026-12-04,sc860) | EXP-01 | `unit-exports` | 全部自有套件之 `src`／`server`／`test` 無任何程式取用 `errResponse`／`.default`(6 套件僅宣告 devDependency);`momo.e2e` 未跑 |
| 監聽埠(`resolvePort`):環境變數 `PORT` > 選項 `port` > 7000;**給了而無效即 `SCREENCTL_CONFIG` 拒啟**(不再靜默改用 7000);`g.mjs` 印訊息並離開碼 1 | 完成(2026-12-14,sc1034,SC1);破壞性:原靜默落在 7000 者現拒啟,README〈共用函式取代自寫〉已載 | PRT-01 | `unit-port`、`api-port` | 選 `chkValue` 之 `'port'`(1~65535)而非 `'listenPort'`(收 0):token 檔名與紀錄檔名含埠號,須啟動前確定;被有效環境變數蓋掉之無效選項不檢查(維持既有優先序) |
| Chrome user data 夾:環境變數 `CHROME_USER_DATA` > 選項 `fdUserData` > `./user_data`;**選項給了而無效(非字串、空字串、純空白、含 NUL)即 `SCREENCTL_CONFIG` 拒啟**;`/chrome/open` 之 `userData` 無效回 400,`ChromeManager.open()` 於關閉既有 Chrome 之前再驗並建夾;建夾失敗回固定訊息 `cannot create user data folder`(不含路徑);相對路徑以啟動當時之工作目錄為準[晚於 1.0.115;破壞性] | 完成(晚於 1.0.105);破壞性,README〈Breaking changes(1.0.105 之後的版本起)〉已載 | UDD-01、UDD-02、UDD-03 | `unit-userData`、`unit-userDataCwd`、`api-userData`、`unit-chromeLaunch`、`api-chromeLaunch` | `mode:'replace'` 關閉舊 Chrome 失敗時會留下已建之空資料夾 |
| 整數設定(`auditLogMaxBytes`、`auditLogKeep`)改 `chkValue`;字串設定改 `trim`;設定／啟動錯誤改 `genErr` | 完成(SC2、SC3、SC6) | CFG-01、CFG-02、CFG-03 | `unit-audit`(`resolveSecurity` 之 SC2 案)、`unit-security` | `chkValue` 較舊自寫寬鬆(收 `'1e4'`、`'+5'`、`'5.0'`),已載 README |
| 錯誤訊息取值(`errText`＝wsemi `getErrorMessage`＋`'unknown error'`);輸出到主控台、紀錄或啟動錯誤之外部錯誤另遮蔽憑證(`errTextMasked`,經 wsemi `maskDiagErr`)[後者晚於 1.0.111] | 完成;字串型 reject 記原文、`null`／`undefined`／空訊息回 `unknown error`、取值永不拋錯;檔案路徑不遮 | ERR-01 | `unit-failInfo`、`routeFactory`、`unit-audit`、`unit-security`、`api-security`、`api-shutdown` | 刻意不套:Joi 驗證失敗(訊息只含欄位名與規則)、evaluate 腳本自己之錯誤(README 載明為原文) |
| 設定物件 `opt` 給了而非一般物件即 `SCREENCTL_CONFIG` 拒啟 | 完成[晚於 1.0.111;破壞性] | CFG-04 | `unit-security`、`api-security` | — |
| 停止訊號(`SIGTERM`、`SIGINT`)只在伺服器執行期間監聽;使用端直接呼叫 `server.stop()` 亦移除,再次啟動時重新監聽[晚於 1.0.111].同一行程有多個實例時,全部收尾完成(或各自逾 60 秒)後才結束行程[晚於 1.0.112;破壞性],收尾期間才登記之實例亦接著收尾,至多 20 輪[晚於 1.0.114;破壞性] | 完成 | SIG-01 | `unit-exitAll`、`api-shutdown` | 同一行程載入兩份本套件者,兩份互不知情;真的訊號未送(以直接呼叫監聽函數代替) |
| 操作紀錄機密清除改 wsemi `maskDiagText`(輸出仍為 `<redacted>`) | 完成(SC4) | AUD-09 | `unit-audit` | 長度未滿 8 之機密照舊不遮蔽;`maskDiagText` 對超過 20000 字元之輸入截斷,單行紀錄遠低於此(測試鎖前提) |
| Linux 後端(xdotool、import、free)改 wsemi `execCli`:失敗只拋固定詞彙(`<prog> failed`／`unavailable`／`timeout`),種類只讀結果之 `failReason`、`errorCode`(不比對 `error` 文字,無此鍵時歸 `failed`);`type` 逾時 `min(300000, 5000 + 30 × 字數)`;截圖暫存 `genTmpFilePath('png',{prefix:'sc_'})`;座標之前一律 `--`、標點鍵改 `U<碼點>`、`\r\n` 為一次 Enter[後三項晚於 1.0.111] | 完成;**Linux 真機未實跑**(本機為 Windows;以 `execCli` 替身與假 xdotool 之真 HTTP 測試驗證) | BKL-01～BKL-04 | `unit-bkLinux`、`api-bkLinux`(`test/tools/fakeBin.mjs`、`fakeBinPreload.cjs`) | **Linux 真機待驗**:①真 xdotool／ImageMagick `import` 之實際行為(含負座標之截圖範圍);②`type` 逾時之每字耗時(30 ms 為 xdotool 預設間隔 12 ms 之 2.5 倍);③`mousemove --` 接負座標、`mousemove --sync --`;④`key U<碼點>` 送出標點.`import` 無假執行檔 |
| `/health` 之 `memory` 30 秒快取改 `cache().getProxy`;按鍵別名查表改 `Object.hasOwn` | 完成(SC11／SC-D6、SC-D1) | HLT-01、KEY-01 | `api-health`、`keyAlias` | `getProxy` 會快取 `null`,故 `fun` 內於取不到時拋錯(帳本 HLT-01) |
| 逾時經 wsemi `pmTimeout`(`chromeManager._withDeadline`、清理寬限、evaluate 5 s、各操作之時限與補做);lifecycle 序列化經 `pmKeyMutex`(`_enqueue`) | 完成;逾時訊息為 `<label> timeout[<N>ms]`、判定看 `err.code === 'TIMEOUT'` | TMO-01、LCK-01、TM-07 | `chromeManager`、`api-evaluate`、`api-lanes` | — |
| 計時器相關測試(事件同步;2026-10-30 tm-screenctl) | 完成:`api-audit`(32 個 sleep／輪詢站點→0)、`api-security-g`(`waitUp` 競爭子行程 exit、稽核落檔改 `fs.watch`、否定窗改後續請求界定)、`chromeManager`(queue 閘門、`_withDeadline` 補清計時器斷言)、`momo.e2e`(`sleep(5000)`→`readyState` 與截圖非空白之條件式重試);負載試驗工具 `test/tools/loadTrial.mjs`、`loadPreload.mjs`(整份複製自 wsemi 1.9.33 `test/tools/`,與 wsemi 版位元組全等,環境變數 `WSEMI_LT_*`,不退出失敗鍵 `(mocha did not exit)`,`--run-max` 預設 900 秒;已以本套件用法實跑);測試輔助 `respTap.mjs`、`fileWait.mjs` | TM-01~TM-08 | `api-audit`、`api-security-g`、`chromeManager`、`momo.e2e` | 沒有新增 `opt.onTrace`(稽核寫入器同步且無計時器,src 零改動);已知限制:計時器遲發之重複寫入僅由「收尾」總量守恆案抓,稽核寫入器若改非同步須先加 src 觀察回調;`momo.e2e` 有頭＋外網(預設略過),不納入負載試驗 |

## 最近一次驗證

2027-01-03(外掛驅動 `driver: 'plugin'`;晚於 1.0.116;`dist/`、`docs/` 未重建):

- 全套 `npm test`(平行)**1082 passing / 20 pending / 0 failing**;新增之 pending 為預設略過之 `e2e-plugin`(須 `WSCREENCTL_E2E_PLUGIN=1`,只在容器內跑).
- `playwright` 驅動改前改後逐列對拍(設定、請求、操作紀錄、主控台共 2,203 列):只有 `GET /chrome` 多 `driver` 鍵.
- 容器(Chromium 156,不連外):完整路徑 12 案、狀態轉換 51 項、12 種螢幕與頁面縮放、兩種驅動 399 步(已知不同 27;4 次中 3 次其他 0,1 次只差導頁失敗後之 `url`,成因見 README 之回覆欄位表).
- 變異(改動行,依種子抽樣 1,043 項):存活者逐項補案或附等價之證據;其中既有原始碼 27 項指到對應之案而未重跑確認.背景程式與彈出頁只由容器測試涵蓋.
- 未驗:真的 Chrome、Edge(含未封裝載入之步驟),macOS 之編輯快捷鍵,Firefox 之外掛殼(未做).

2027-01-01(相對之 `fdUserData`／`CHROME_USER_DATA` 於呼叫當時轉為絕對路徑;晚於 1.0.115;`dist/`、`docs/` 未重建):

- 測試端之拒絕啟動改用 `w-playwright` 1.0.23 之 `denyBrowserForTest`(PW-07).
- 全套 `npm test`(平行)**885 passing / 8 pending / 0 failing**,pending 名單未變.
- 修前紅:3 檔對改前 `src/` 14 項失敗;絕對路徑 3 案改前即綠(對照).
- 變異(改動行全部,31 項):30 被殺;其餘 1 項等價(未給選項時之預設 `null` 改 `undefined`).
- 未驗:同下一段.

2026-12-30(fb1927,第四批外審發現之修正:停止時之殘留關閉、清理之補試、陸續登記之實例、replace 之兩個關閉、`lastError` 之文件;晚於 1.0.114;`dist/`、`docs/` 未重建):

- 全套 `npm test`(平行)**874 passing / 8 pending / 0 failing**,pending 名單未變;攔安裝版瀏覽器與對外連線之守門 0 次.
- 修前紅:3 檔對改前 `src/` 13 項失敗;4 處修正各改回舊寫法,皆轉紅.
- 變異(改動行全部,90 項):84 被殺;其餘 6 項為 2 項補案後重跑被殺,4 項等價.
- 計時與關閉之 4 檔連跑 20 次皆 0 失敗.
- 發布前複驗(主控):替身 context 加假時鐘,隨機之關閉時長、結果與呼叫時刻 260 次,陸續登記之實例 400 次,現行皆 0 違反(改前之原始碼:停止時不等 41、`DELETE /chrome` 提早判失敗 3、漏收尾 256).
- 清理做過一次而仍刪不掉舊檔者,等下一次輪替再試(維持;每筆寫入都重試會使刪不掉之舊檔拖慢每一筆紀錄).
- 未驗:真 Chrome 之關閉逾時、真的 `SIGTERM`／`SIGINT`;其餘同下一段.

2026-12-29(sc1844,外審發現之修正:關閉之成敗、清理舊紀錄、多實例結束、鍵名單一來源、去重;晚於 1.0.112;`dist/`、`docs/` 未重建):

- 全套 `npm test`(平行)**856 passing / 8 pending / 0 failing**,pending 名單未變;攔安裝版瀏覽器之守門 0 次.共跑 7 次,1 次紅:`api-chromeLaunch` PW-04,測試用戶端 10 秒即放棄,短於本套件之啟動時限 20 秒;用戶端時限已改 30 秒(`test/tools/rawHttp.mjs`),並於 `w-mousekey` 1.0.127 下重跑全套.
- 修前紅:8 檔對改前 `src/` 28 項失敗,`unit-exitAll` 因模組不存在而載入失敗.逐項改回 13 項全數轉紅.
- 變異(改動行全部,183 項):174 被殺;其餘 9 項為 6 項補案後重跑被殺,3 項等價.
- 新舊對拍 9,869 個輸入,44 個不同,全為 `pgup`、`pgdn` 之紀錄文字.
- 計時與關閉之 4 檔連跑 20 次皆 71 通過、0 失敗.
- 未驗:真 Chrome 之關閉逾時、真的 `SIGTERM`／`SIGINT`;其餘同下一段.

2026-12-28(sc1776b,外審發現之修正與測試之瀏覽器隔離;晚於 1.0.111;`dist/`、`docs/` 未重建):

- 主控驗收(同日):`host` 非迴路而沒有 token 之拒啟訊息改為不含所給之值(SEC-08);操作紀錄輪替(隨機注入失敗,3 種子 × 60 組)與 Chrome 開關(隨機排程,3 種子 × 600 組)之隨機檢查 0 不符,1.0.111 分別有 107 與 359 處不符;改後全套重跑,數字同下.
- 全套 `npm test`(平行)**824 passing / 8 pending / 0 failing**,pending 名單未變(`momo.e2e` 4 案＋POSIX 專屬 4 案);攔安裝版瀏覽器之守門與底層替身皆 0 次.
- 修前紅:14 檔對改前 `src/` 52 項失敗.逐項改回 31 項全數轉紅.
- 變異(改動行全部,329 項):320 被殺;其餘 9 項為 6 項補案、1 項修正測試之等待迴圈後重跑被殺,1 項等價,1 項為同步懸置.
- 停止、閘門、輪替、底層替身之 4 檔連跑 20 次皆 48 通過、0 失敗.
- 未驗:Linux 真機(負座標、標點之 `U<碼點>`)、Windows 端換行之實際送出、真 Chrome(`momo.e2e`)、系統級鍵鼠之實際動作.

2026-12-26(升級 `w-serv-gate` 至 1.0.2、`wsemi` 至 1.9.127;`src` 未改):全套 `npm test` **760 passing / 8 pending / 0 failing**,pending 名單未變;`api-security-g` 新增一案,配 1.0.1 之關卡為紅、配 1.0.2 為綠.

2026-12-24(gs1531,改用 `w-serv-gate`、失敗之狀態碼與固定文字、名額與時限;`dist/`、`docs/` 未重建):

- 全套 `npm test`(平行)**735 passing / 8 pending / 0 failing**;改前 659／8／0,pending 名單逐項相同(`momo.e2e` 4 案＋POSIX 專屬 4 案).
- 修前紅:現行測試配改前 `src/` 123 項失敗(新模組之測試檔為載入即失敗);標「對照」者 P3、L3、L12、T2、停止後再啟動改前即綠.
- 變異(改動行之機械變異,抽樣 200／1043):194 被殺、6 存活、0 逾時;存活者 2 個補案後重跑皆被殺,4 個等價.
- 組合鍵補做放開之實測(受管 headless shell,一次;當時為四個修飾鍵一併送出):頁面級直接送出不認得之組合鍵後按 `a`,`event.ctrlKey` 為 `true`;經本服務送出者為 `false`.
- 未驗:Linux 真機、真 Chrome(`momo.e2e`)、系統級鍵鼠之實際動作.

2026-12-25(停止程序先停名額、組合鍵逐鍵放開、紀錄之 `path` 不記無法解析之請求目標,含 `@` 之片段改記 `<masked>`):

- 全套 `npm test`(平行)**759 passing / 8 pending / 0 failing**,pending 名單未變(`momo.e2e` 4 案＋POSIX 專屬 4 案).
- 受影響之 16 檔(不平行)**411 passing / 4 pending / 0 failing**;計時與並行之 5 檔(`api-lanes`、`api-permissions`、`unit-audit`、`unit-genLane`、`unit-splitKeys`)連跑 20 次皆 181 通過、0 失敗.
- 變異(指定之 37 項,含名額之歸屬、停止之時點、補做放開、路徑之遮蔽):全部轉紅.
- 組合鍵逐鍵放開以 playwright-core 之鍵盤類別核對(不起瀏覽器,12 種組合):失敗後沒有任何鍵仍按住,頁面沒有收到未按下之鍵之 keyup.
- 未跑:會起瀏覽器、`g.mjs` 子行程或假執行檔之 `api-chromeLaunch`、`api-security-g`、`api-bkLinux`、`momo.e2e`;現行之逐鍵放開未以真瀏覽器實測.

**附註**:

- 測試接縫:`WScreenctl({ backend })` 可注入系統級後端替身(進階/測試用),`persistToken(file, token, { replace, fsApi })` 可注入檔案系統故障.
- token 檔:預設 `~/.w-screenctl/token-<port>`(非預設位址為 `token-<位址>-<port>`,每次啟動重生、暫存檔 rename 取代);明指之 `tokenFile` 存在則讀、不存在則新建(`link`,已存在即 EEXIST 拒絕啟動).

## 發布前檢查(給主控)

- 發布前 `dist` 判準:`grep -c SCREENCTL_TOKEN`、`grep -c audit-` ≥ 1,`grep -cE "require\([\"']playwright(-core)?[\"']\)"` 為 0、`grep -cE "require\([\"']w-playwright[\"']\)"` ≥ 1(external);目前版控內之 `dist` 皆符合(2026-12-04).
- `npm pack --dry-run`:`.npmignore` 已於 `ebd0010` 移除(依 npm 讀 `.gitignore`),2026-11-13 為 112 檔(含 `test/`、`docs/`、`sgud/`),須含 `src/security.mjs`、`src/auditLog.mjs`、`src/chromeManager.mjs`.
- 真 Chrome 之 `momo.e2e`(預設略過,`WSCREENCTL_E2E_REAL=1` 才跑):開始前錯誤密碼次數須為 0,於守門監看下執行,結束後須仍為 0(帳本 PW-05、PW-06).
- 破壞性變更(下一版發布說明須寫):套件入口移除具名匯出 `errResponse`,`require('w-screenctl')` 之回傳值即啟動函式(`.default` 不再存在);見 README〈Breaking changes〉.
- 測試/驗證腳本不得寫真實 `~/.w-screenctl`:跑完以 `ls ~/.w-screenctl` 確認不存在(AUD-08).
- 行為變更(1.0.107 之後之版本,已載 README〈Breaking changes(1.0.107 之後的版本起)〉18 條):失敗之狀態碼與文字、名額與時限、自加路由、`tokenFile`／`auditLogFile` 無效即拒啟等.`dist` 未重建,仍為舊版;`toolg/gDistRollup.mjs` 之 external 未列 `w-serv-gate`,重建時會一併打包(與 `w-mousekey`、`wsemi` 相同),是否列入由主控決定.
- 先前版本之行為變更(已載 README〈共用函式取代自寫〉):①給了而無效之 `PORT`／`port` 現以 `SCREENCTL_CONFIG` 拒啟(原靜默改用 7000);②逾時訊息 `X timeout Nms`／`evaluate timeout 5s` 改為 `X timeout[Nms]`(`code` 為 `TIMEOUT`);③Linux 後端失敗之 `error` 改固定詞彙(`xdotool failed`／`unavailable`／`timeout`,不含打字內容與引數);④`xdotool type` 之逾時隨字數放寬(`min(300000, 5000 + 30 × 字數)` ms);⑤`errResponse(null)` 之 `error` 由 `'null'` 變 `'unknown error'`.發布 `dist` 須由主控重建(本輪未動 `dist/`).
