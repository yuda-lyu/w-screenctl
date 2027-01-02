# 規則帳本:外掛驅動

本檔為 `rulebook.md` 之分冊,總說明與索引見該檔.

**背景**:`driver: 'plugin'` 時 `/chrome/*` 不啟動瀏覽器,改由使用者自己之瀏覽器內之外掛執行;使用者按下允許者才受控.兩端之分工:

| 端 | 檔 | 負責 |
|---|---|---|
| 伺服器 | `src/pluginLink.mjs` | 接受連線、互證配對碼、保活 |
| 伺服器 | `src/pluginManager.mjs` | 授權、指令之送出與結果、失敗之分類;介面與 `ChromeManager` 相同,路由不因驅動而分支 |
| 伺服器 | `src/util/pluginPage.mjs`、`keyLayout.mjs`、`macCommands.mjs`、`parseEvalValue.mjs` | 交給路由之 `page`:把滑鼠、按鍵、打字展開為事件;evaluate 結果之還原 |
| 兩端共用 | `src/plugin/core/protocol.js`、`pairing.js` | 協定之表與檢查;配對之驗算.Node 與瀏覽器皆載入,不得使用只有其中一邊才有之功能 |
| 外掛核心 | `src/plugin/core/` 其餘各檔 | 連線與重連(`link.js`)、指令之檢查與執行(`commands.js`、`control.js`)、背景程式、彈出頁;不知道是哪一種瀏覽器 |
| 外掛之殼 | `src/plugin/<殼>/driver.js`、`manifest.json` | 對瀏覽器之操作;各瀏覽器之差異只在此處 |
| 匯出 | `src/exportPlugin.mjs` | 核心與殼原樣複製成一個資料夾 |

測試標題之 `PLG-xx` 與本檔同號.測試指令(預設不起瀏覽器):

```bash
node node_modules/mocha/bin/mocha.js --parallel test/api-plugin.test.mjs "test/unit-plugin*.test.mjs" --timeout 180000
```

## 規則

| 規則 | 須長成什麼樣 | 盤點指令 | 站點全集與判準 | 測試 |
|---|---|---|---|---|
| PLG-01 連線端點 | 與 HTTP 同一埠之 `/plugin`.只攔該路徑之 WebSocket 升級(`http.createServer({ shouldUpgradeCallback })`),其他帶升級標頭之請求照一般請求處理;Node 沒有此功能之版本(24.9 之前)者,其他路徑之升級請求回 404.`GET /plugin` 為公開之一般路由,直接呼叫者 426 `UPGRADE_REQUIRED`;升級時以 `server.inject` 走這條路由,Host 由關卡判定(SEC-06),不另寫判定;來源見 SEC-16.`driver` 為 `playwright` 者不建立端點 | `git grep -n --untracked "isPluginUpgrade" -- src`(3:定義、`createServer`、升級處理);`git grep -n --untracked "server\.inject(" -- src`(1);`git grep -n --untracked "'/plugin'" -- src`(1:協定表之 `PATH`) | 站點=`pluginLink.mjs`、`WScreenctl.mjs` 之路由=已套 | `api-plugin` PLG-01 |
| PLG-02 協定只寫在一份表 | 訊息之種類、方向、欄位、上限、失敗代碼、關閉代碼、結束原因只在 `protocol.js`,兩端皆以 `readMessage(data, from)` 檢查收到之訊息:種類或方向不在表上、多一欄、少一欄、欄位不合者一律不處理並關閉連線(4004).新增訊息或欄位須先改該表與下方之表;不相容之改變才加 `PROTOCOL`,與套件版本無關,不符者關閉 4001 並於彈出頁說明須更新 | `git grep -n --untracked "readMessage(" -- src`(3:定義、`pluginLink.mjs`、`link.js`);`git grep -n --untracked "JSON\.parse(" -- src/plugin src/pluginLink.mjs src/pluginManager.mjs`(1:`readMessage` 內) | 收訊站點=2(兩端各 1)=已套 | `unit-pluginProtocol`、`api-plugin` PLG-02 |
| PLG-03 雙方互證,配對碼不傳送 | 次序:外掛 `hello`(亂數)→ 伺服器 `welcome`(亂數、以字樣 `server` 所算者)→ 外掛驗過才回 `prove`(以字樣 `plugin` 所算者)→ `ready`.證明為 HMAC-SHA256,內容為 `<字樣>:<外掛亂數>:<伺服器亂數>`.驗算只在 `pairing.js`,以 WebCrypto 之 `verify` 比對,不自行比字串.任一方不符即關閉 4002.外掛驗過伺服器之前只送出協定版本與亂數,不送分頁資訊、不受理指令 | `git grep -n --untracked "subtle" -- src`(4:匯入金鑰、簽、驗、說明,皆於 `pairing.js`);`git grep -n --untracked "checkProof(" -- src`(3:定義、兩端各 1) | 站點=`pairing.js`=已套 | `unit-pluginProtocol` PLG-03、`api-plugin` PLG-03、`unit-pluginControl` PLG-03(假伺服器);容器 `pluginStates` 之 fake 段 |
| PLG-04 上限與時限 | 只寫在 `LIMITS`(下表).未配對之連線數於非同步之 Host 判定之前先占名額;未配對之大小以收到之位元組累計,不以訊息計.外掛送出結果前先量大小.指令之時限由伺服器隨指令送出(取自 `opLimits`),外掛到期即停並放開按住者;伺服器多等 1 秒仍沒有結果才自行放棄,晚到之結果丟棄.附掛分頁亦有時限:分頁已當掉或沒有回應時,附掛之指令永遠沒有回覆 | `git grep -n --untracked "limits\.\(ms\|max\|bytes\|miss\)" -- src`(17:各上限之使用處,沒有寫死之數字) | `LIMITS` 之每一項皆有使用處=已套 | `unit-pluginProtocol`(數值)、`unit-pluginManager` PLG-04、`api-plugin` PLG-04、`unit-pluginControl` PLG-04 |
| PLG-05 一次只有一個授權,操作綁定授權 | 代號由伺服器產生,只存於記憶體.`grant` 只在使用者按下允許時送出,以最新一次為準,前一個收到 `replaced`.`withPage` 交出之 `page` 綁定當時之授權與連線,每則指令帶代號;授權結束時執行中者立即失敗(`chromeState`,得 `CHROME_NOT_OPEN`),其後之步驟不送出.外掛結束控制之前先放開按住之滑鼠鍵與按鍵.附掛完成到取得授權之間分頁即失去者,取得後立即結束並告知原因 | `git grep -n --untracked "type: 'grant'" -- src`(1:`control.js`);`git grep -n --untracked "begin(" -- src/pluginManager.mjs`(2:允許、`replace`;定義為箭頭函數不在內) | 站點=上列=已套 | `unit-pluginManager` PLG-05、`api-plugin` PLG-05、`unit-pluginControl` PLG-05;容器 `pluginStates` 之 switch 段 |
| PLG-06 中斷與續行 | 中斷期間 `isOpen()` 為 false,執行中與新到之操作立即失敗,不等待、不重送(重送會使點擊執行兩次).外掛每 5 秒重連,只可送 `resume` 並帶原代號;60 秒內成功者恢復,`createdAt` 不變.被取代、已結束、伺服器不認得之代號一律 `refused`.滿 60 秒,或被拒者,外掛自行結束並解除附掛.中斷期間改允許另一個分頁而失敗者,原控制仍為中斷,重新連線續行:有連線不等於控制中,狀態以中斷之時刻判定.背景程式被收掉後由 `storage.session` 取回代號.沒有受控分頁時不維持連線 | `git grep -n --untracked "type: 'resume'" -- src`(1:`control.js`);`git grep -n --untracked "storage\.session" -- src/plugin`(1:`background.js`);`git grep -n --untracked "msLostAt !== 0\|msLostAt === 0" -- src`(2:狀態之判定、允許失敗後之續行) | 站點=上列=已套 | `unit-pluginManager` PLG-06、`api-plugin` PLG-06、`unit-pluginControl` PLG-06;容器 `pluginStates` 之 gap、restart 段 |
| PLG-07 頁面操作與 Playwright 之結果相同 | 鍵盤表、組合鍵之切法、滑鼠事件之次序與 playwright-core 相同,由伺服器展開,外掛只執行已展開之事件;有不認得之鍵名者一個事件都不送.左鍵按住期間接手拖放(`Input.setInterceptDrags`),不使作業系統開始拖放.網頁之提示框自動取消;離開頁面之確認只在由指令引起、且不是允許當時已開著之文件時自動接受.失敗以代碼回傳,文字一律為伺服器端之固定文字(FAIL-01),唯一例外見 PLG-08.**背景分頁**:附掛後開啟焦點模擬;截圖與滾動期間另開 1×1 之畫面串流,否則有頭視窗之背景分頁不產生畫面,截圖常逾 5 秒沒有回覆 | `git grep -n --untracked "withFrames(" -- src`(2:截圖、滾動;定義為箭頭函數不在內);`git grep -n --untracked "playwright-core" -- test/unit-pluginPage.test.mjs`(6:鍵盤表與編輯指令之比對來源) | 站點=`pluginPage.mjs`、`driver.js`=已套;macOS 之編輯指令沒有實測=已知缺口 | `unit-pluginPage`、`unit-pluginDriver` PLG-07、`api-plugin` PLG-07;容器 `pluginParity`、`pluginScale` |
| PLG-08 執行程式碼須兩邊都開 | 伺服器之 `enableEvaluate` 與外掛之勾選皆開才執行;外掛未開者 403 `EVALUATE_DISABLED` 與專用文字.於頁面全域以間接 `eval` 執行,結果在頁內轉為可傳送之格式(`pageEval.js`),由 `parseEvalValue.mjs` 還原,規則同 playwright-core.腳本自己之錯誤以原文回覆,前綴與 Playwright 驅動相同;其餘失敗不以原文 | `git grep -n --untracked "EVALUATE_OFF" -- src`(3:協定表、`control.js`、`pluginManager.mjs`) | 站點=上列=已套 | `unit-pluginPage` PLG-08、`api-plugin` PLG-08、`unit-pluginControl` PLG-08;容器 `pluginParity` 之 evaluate 各項 |
| PLG-09 開啟與結束 | `open` 不啟動瀏覽器:沒有受控分頁者 503、`retry: 'never'`(自己回 `after_recovery` 會使照契約重試者無限迴圈),中斷期間 `after_1s`.有受控分頁者先向外掛取目前網址,不同才導頁.`replace` 依序為背景開新分頁、附掛、換授權、導頁,換授權之前任一步失敗者關掉新分頁而原分頁維持受控;沒有得到結果者結束控制.只關由 `replace` 開出之分頁,使用者之分頁一律不關.可開啟之網址由外掛於導頁之前判斷(`isUrlOk`).停止程序(含直接呼叫 `server.stop()`)先告知外掛 `stopping` 再關閉連線,否則外掛會當成中斷而一再重連 | `git grep -n --untracked "E_PLUGIN_NO_TAB\|E_PLUGIN_BREAK" -- src`(3:`failInfo.mjs` 2、`pluginManager.mjs` 1);`git grep -n --untracked "closeTab(" -- src/plugin`(2:解除由 `replace` 開出者、`replace` 失敗時之新分頁) | 站點=`pluginManager.mjs`、`control.js`=已套 | `unit-pluginManager` PLG-09、`api-plugin` PLG-09、`unit-pluginControl` PLG-09;容器 `e2e-plugin` PLG-09 |
| PLG-10 設定 | `driver`、`pluginToken`、`pluginTokenFile` 之優先序、無效值、檔案權限與啟動輸出比照 `token`、`tokenFile`(SEC-09、SEC-11、SEC-13),差異兩點:配對碼檔已存在即沿用(含預設位置),不覆寫;配對碼不得與 `token` 相同.`driver` 為 `playwright` 者後兩項一律不讀;為 `plugin` 者不讀 `fdUserData`.給了 `opt.chromeManager` 替身者以替身為準 | `git grep -n --untracked "resolveDriver(\|resolvePluginToken(" -- src`(4:定義 2、呼叫 2) | 站點=`security.mjs`、`WScreenctl.mjs`=已套 | `unit-pluginManager` PLG-10、`api-plugin` PLG-10 |
| PLG-11 匯出、權限、彈出頁 | 匯出時才由核心與殼組成,原樣複製,不壓縮、不打包、不含第三方程式、不載入遠端內容;不設成品夾.另有他物之資料夾拒絕,一個檔案都不寫.chromium 殼之權限只有 `debugger`(附掛與操作)與 `storage`(設定與授權之保存),不設 `externally_connectable`;內部訊息檢查寄件者.核心不判斷是哪一種瀏覽器.彈出頁之文字皆在 `_locales`,兩種語系之鍵相同;配對碼不交給彈出頁,存下後只顯示遮蔽 | `git grep -n --untracked "chrome\.debugger" -- src/plugin`(6:皆於 `chromium/driver.js`,其一為說明);`git grep -n --untracked "chrome\.storage" -- src/plugin`(3:皆於 `core/background.js`);`git grep -n --untracked "sender" -- src/plugin/core/background.js`(2:監聽與寄件者之檢查) | 權限 2 項各有使用處=已套 | `unit-pluginExport`、`unit-pluginControl` PLG-11;容器 `pluginPopup`(24 種狀態) |
| PLG-12 真的瀏覽器只在容器內 | 載入外掛須完整之 Chromium,會起有頭視窗;一律在 Linux 容器內執行,不在使用者之電腦開啟,不使用使用者之設定檔夾.`e2e-plugin` 與 `test/tools/` 之四支實測腳本皆先以 `isE2ePlugin()` 判定:`WSCREENCTL_E2E_PLUGIN` 恰為 `'1'`,且為 Linux 容器;不合者 `e2e-plugin` 整檔略過(PW-06),實測腳本印一行即結束 | `git grep -ln --untracked "pluginBrowser.mjs" -- test`(5:`e2e-plugin` 與四支實測腳本) | 站點=上列=已套 | 指令見下 |

## 協定(版本 1)

每則訊息為一個 JSON 物件,`type` 為種類.連線後依序為配對、`ready`,其後兩端依下表收送.`api-plugin`、`unit-pluginProtocol` 逐項比對.

| 種類 | 方向 | 欄位 | 說明 |
|---|---|---|---|
| `hello` | 外掛 → 伺服器 | `protocol` 整數、`nonce` 64 個十六進位字元 | 第一則 |
| `welcome` | 伺服器 → 外掛 | `protocol`、`nonce`、`mac` 64 個十六進位字元 | 伺服器之證明 |
| `prove` | 外掛 → 伺服器 | `mac`、`info`:`browser`(`chrome`、`edge`、`firefox`、`chromium`)、`version`、`platform`、`input`(`native`、`simulated`)、`evaluate` 布林 | 外掛之證明 |
| `ready` | 伺服器 → 外掛 | 無 | 配對完成 |
| `ping` | 伺服器 → 外掛 | 無 | 每 10 秒 |
| `pong` | 外掛 → 伺服器 | 無 | 先呼叫一次 `runtime.getPlatformInfo()` 再回 |
| `grant` | 外掛 → 伺服器 | `url` | 使用者按下允許 |
| `resume` | 外掛 → 伺服器 | `grant`、`url` | 重連後接續 |
| `granted` | 伺服器 → 外掛 | `grant` 32 個十六進位字元 | 允許或接續成立 |
| `refused` | 伺服器 → 外掛 | 無 | 不認得之代號,或停止中 |
| `end` | 兩端皆可 | `grant`、`reason` | 控制結束.外掛:`stopped`、`cancelled`、`closed`、`crashed`、`unsupported`;伺服器:`replaced`、`released`、`stopping` |
| `url` | 外掛 → 伺服器 | `grant`、`url` | 主框架之網址改變 |
| `setting` | 外掛 → 伺服器 | `evaluate` | 勾選改變 |
| `cmd` | 伺服器 → 外掛 | `id`、`grant`、`op`、`args`、`ms` | 指令;`ms` 為時限 |
| `result` | 外掛 → 伺服器 | `id`、`isOk`、`value`、`code`、`text`(後三者可省略) | 結果 |

| 指令 `op` | `args` | 結果 `value` |
|---|---|---|
| `url` | 無 | `{ url }` |
| `navigate` | `url` | `{ url }` |
| `screenshot` | 無 | `{ data }`(base64 之 PNG) |
| `evaluate` | `script` | 轉換後之值 |
| `input` | `events`:1～100 個,每個為 `mouse`、`wheel`、`key`、`text` 之一 | 無 |
| `replace` | `next`:新授權之代號 | `{ url }` |
| `close` | 無 | 無 |

| 失敗代碼 | 意義 | 對請求端 |
|---|---|---|
| `NO_GRANT`、`GONE` | 控制已結束、頁面已不在 | 503 `CHROME_NOT_OPEN` |
| `TIMEOUT` | 時限到期 | 504 `TIMEOUT` |
| `EVALUATE_OFF` | 沒有勾選允許執行程式碼 | 403 `EVALUATE_DISABLED` |
| `SCRIPT` | 腳本自己之錯誤 | 500 `UNKNOWN`,原文 |
| `NET` | 導頁失敗,`text` 為 `net::ERR_` 開頭之代碼 | 500 `UNKNOWN`,`navigation failed: net::ERR_…` |
| `BAD_URL`、`UNSAVED`、`DIALOG`、`TOO_LARGE`、`UNREACHABLE` | 不接受之網址;有未儲存之內容;使用者自己引起之確認框開啟中;結果過大;內嵌框架內無法操作之位置 | 500 `UNKNOWN`,各有固定文字 |
| `BAD_COMMAND`、`FAILED` | 指令不合;其他 | 500 `UNKNOWN`,`the operation failed` |

| 上限或時限 | 值 |
|---|---|
| 完成配對 | 5 秒;同時至多 5 條未完成者,每條累計 8 KiB |
| 保活 | 每 10 秒一次,連續 2 次沒有回覆即斷線;外掛 35 秒沒有收到任何訊息即視為中斷 |
| 重連 | 每 5 秒一次,滿 60 秒結束控制 |
| 一則訊息 | 伺服器收 64 MiB;外掛之結果 48 MiB |
| 網址、腳本、錯誤文字 | 65,536、100,000、20,000 字元 |
| 座標、滾動量 | 絕對值 50,000、10,000 |
| 指令時限 | 至多 320 秒 |

| 關閉代碼 | 意義 |
|---|---|
| 4001、4002、4003 | 協定版本不符、配對碼不符、配對逾時 |
| 4004 | 不合格式之訊息 |
| 4005 | 同一授權已由另一條連線續行 |
| 4006、4007 | 伺服器停止、不再需要連線 |

## 容器內之實測(PLG-12)

映像須有 Node 24 以上、`chromium`、`xvfb-run`;本套件之根唯讀掛載,不連外.環境變數 `WSCREENCTL_E2E_PLUGIN=1` 由容器之參數給;容器以 `--init` 起,否則 `xvfb-run` 作為第一個行程時收不到 Xvfb 之就緒訊號而停住.各段獨立,逐段執行:

| 對象 | 指令(於容器內,工作目錄為套件根) |
|---|---|
| 完整路徑,無頭與有頭 | `xvfb-run -a node node_modules/mocha/bin/mocha.js test/e2e-plugin.test.mjs --timeout 180000` |
| 兩種驅動之對拍 | `node test/tools/pluginParity.mjs <結果檔>`;差異不在 `KNOWN` 者離開碼 1 |
| 12 種縮放 | `xvfb-run -a -s "-screen 0 2400x1800x24" node test/tools/pluginScale.mjs` |
| 狀態轉換 | `xvfb-run -a -s "-screen 0 1280x900x24" node test/tools/pluginStates.mjs <段>`;段為 `switch`、`gap`、`restart`、`fake`、`window`、`cancel`,`gap` 約 70 秒 |
| 彈出頁各狀態之圖 | `node test/tools/pluginPopup.mjs <輸出夾> [zh-TW,en 擇一] [light,dark 擇一]`;產出後逐張看過 |

兩種驅動之差異(對拍之 `KNOWN`):`GET /chrome` 另有兩鍵;可開啟之網址;有不認得之鍵者一個事件都不送;腳本錯誤文字第一行之後之堆疊.
