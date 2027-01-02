# w-screenctl
An operator for chrome or system in nodejs.

![language](https://img.shields.io/badge/language-JavaScript-orange.svg) 
[![npm version](http://img.shields.io/npm/v/w-screenctl.svg?style=flat)](https://npmjs.org/package/w-screenctl) 
[![license](https://img.shields.io/npm/l/w-screenctl.svg?style=flat)](https://npmjs.org/package/w-screenctl) 
[![npm download](https://img.shields.io/npm/dt/w-screenctl.svg)](https://npmjs.org/package/w-screenctl) 
[![npm download](https://img.shields.io/npm/dm/w-screenctl.svg)](https://npmjs.org/package/w-screenctl) 
[![jsdelivr download](https://img.shields.io/jsdelivr/npm/hm/w-screenctl.svg)](https://www.jsdelivr.com/package/npm/w-screenctl)

## 定位
以HTTP API操控Chrome與桌面滑鼠鍵盤及截圖之服務

## 何時用 / 不適用
- 適用:讓 AI agent 或外部腳本經 HTTP 開啟、操作並截圖本機 Chrome
- 適用:以同一組 HTTP API 操作使用者自己正在用之 Chrome 或 Edge 之一個分頁(由使用者安裝外掛並允許,見[以外掛操作使用者自己之瀏覽器](#以外掛操作使用者自己之瀏覽器))
- 適用:以同一組 HTTP API 操控桌面滑鼠、鍵盤與整螢幕截圖(可用 `enableSystem: false` 關閉)
- 適用:常駐為服務,以 Bearer token 驗證並記錄操作(`auditLog`)
- 不適用:在自己的 Node.js 程式內直接操控滑鼠鍵盤或做影像比對,請用 `w-mousekey`(僅 Windows)
- 不適用:只需在程式內啟動 Playwright 瀏覽器,請用 `w-playwright`
- 不適用:多分頁或多瀏覽器並行(僅支援單一 Chrome、單一 page)

## API 一覽
<!-- wpt:api:start files=WScreenctl.mjs,exportPlugin.mjs -->

| 名稱 | 參數 | 說明 |
| --- | --- | --- |
| WScreenctl | [opt], [opt.port], [opt.fdUserData], [opt.driver], [opt.pluginToken], [opt.pluginTokenFile], [opt.host], [opt.token], [opt.tokenFile], [opt.enableEvaluate], [opt.enableSystem], [opt.auditLog], [opt.auditLogFile], [opt.auditLogMaxBytes], [opt.auditLogKeep], [opt.allowedOrigins], [opt.maxConcurrent], [opt.maxQueue], [opt.queueTimeoutMs], [opt.logDetail], [opt.funLog], [opt.debug], [opt.backend], [opt.chromeManager], [opt.allowedHosts] | 啟動 w-screenctl 服務，對外提供 REST API 控制作業系統桌面（滑鼠、鍵盤、截圖）與 Chrome 瀏覽器 |
| exportPlugin | fd, opt, opt.browser, [opt.server], [opt.token] | 匯出瀏覽器外掛之資料夾，供使用者以瀏覽器之「載入未封裝項目」載入（搭配 WScreenctl 之 `driver: 'plugin'`） |

<!-- wpt:api:end -->

## Installation

### Using npm(ES6 module):
```alias
npm i w-screenctl
```

### 前置依賴（系統側）

| 平台 | 必裝 | 用途 |
|---|---|---|
| 全部 | Google Chrome | `/chrome/*` 經自有套件 `w-playwright` 以 Playwright `channel: 'chrome'` 啟動系統實機 Chrome（須自行安裝；見下方〈瀏覽器之取得與啟動〉）。`driver: 'plugin'` 者不需要，改由使用者之瀏覽器執行 |
| Linux | `xdotool`、`imagemagick` | 系統級 mouse/keyboard、`/screenshot` |
| Windows | 無額外需求 | `w-mousekey` 已含 AHK 64-bit |

```bash
# Ubuntu / Debian
sudo apt install xdotool imagemagick

# Fedora / RHEL
sudo dnf install xdotool ImageMagick
```

### 瀏覽器之取得與啟動（w-playwright）

`/chrome/*` 一律經自有套件 `w-playwright`（`launchChromiumPersistent`）啟動瀏覽器，本套件不直接依賴 `playwright`／`playwright-core`：

1. **安裝即帶入 `playwright-core`**（版本由 `w-playwright` 精確鎖定，實裝版本以 `npm ls playwright-core` 查）。使用端不需、也不應另裝 `playwright` 或 `playwright-core`；實裝版本與 `w-playwright` 內附之預設清單不符（例如以 overrides 換了版本）時，`/chrome/open` 拒絕啟動（`error`：`playwright-core version does not match w-playwright`；兩個版本號見伺服端紀錄之原文，須開啟 `logDetail`）。
2. **須安裝 Google Chrome**：服務本身只以 `channel: 'chrome'` 啟動系統實機 Chrome，**不使用** Playwright 受管之瀏覽器（headless shell、Chromium），執行服務不需下載任何瀏覽器，也不要另以 Playwright 之命令列工具安裝（本套件用不到；依賴樹中他版 Playwright 被提升時還會下載到不同版本）。Chrome 之位置可用 `w-playwright` 之 `findSystemChrome()` 確認（只判檔案存在，不啟動）。
3. **離線**：執行服務之目標機只需已安裝 Google Chrome，不需 Playwright 之瀏覽器資料夾，亦不需設定 `PLAYWRIGHT_BROWSERS_PATH`。
4. **跑本套件之測試**（`npm test`）另需 Playwright 受管之 headless shell（`test/api-chromeLaunch.test.mjs` 之真路徑案以之真啟動一次；未安裝時該案 skip）：以 `w-playwright` 取得——`import wpw from 'w-playwright'; await wpw.ensureChromium()`。離線時於可連網之機器以同版 `w-playwright` 執行 `ensureChromium()`，把 Playwright 之瀏覽器資料夾（Windows 預設 `%LOCALAPPDATA%\ms-playwright` 內之 `chromium_headless_shell-<編號>`，編號隨 `playwright-core` 版本而定，以 `ensureChromium()` 實際下載到之資料夾為準）複製至目標機，並以 `PLAYWRIGHT_BROWSERS_PATH` 指向該資料夾（**須在載入 `w-playwright` 之前設定**）。預設之 `npm test` 不開有頭瀏覽器、不啟動安裝版瀏覽器、不連外部網站。唯一需要三者的 `test/momo.e2e.test.mjs`（以有頭之安裝版 Chrome 開外部網站）預設略過（各案 pending 並印原因），只在環境變數 `WSCREENCTL_E2E_REAL=1`（值須恰為 `1`）明示開啟時才跑；請只在無人使用之桌面開啟。
5. **守門參數（一律加入，無法關閉）**：Windows 上 Chrome 153 起，每啟動一個新的瀏覽器根行程，即以無效密碼替目前使用者呼叫一次 `LogonUser`（安全性紀錄 4625、錯誤密碼次數 +1；本機原則常為 10 分鐘內 10 次即鎖定帳號）；停用 Chromium 功能 `AutofillAiWalletPrivatePasses` 即不再發生。Chromium 對多個 `--disable-features` 只取最後一個，故 `w-playwright` 於每次啟動之命令列**恰給一個** `--disable-features`，其值為「Playwright 預設清單、`AutofillAiWalletPrivatePasses`、本套件自給之 `Translate`」之去重聯集（`Translate` 不論該版 Playwright 之預設清單是否本即含之，去重後只出現一次）。
6. **不支援之環境變數**：`PWDEBUG`（inspector 模式）、`SELENIUM_REMOTE_URL` 會使守門參數失效，設定時凡需啟動 Chrome 之 `/chrome/open`（尚未開啟，或 `mode: 'replace'`）一律失敗（`error`：`unsupported environment: PWDEBUG` 等；`replace` 時舊頁已先關閉）；已開啟而重用者不啟動，照常回應。
7. **選用之執行期登入守門**：環境變數 `W_PLAYWRIGHT_LOGON_GUARD=1` 時，`w-playwright` 於每次啟動 Chrome 前讀目前 Windows 使用者之錯誤密碼次數，≥1、帳號已鎖或讀不到即拒絕（`error`：`logon guard: …, launch refused`）。預設關，供須於啟動「之前」擋下之環境（如連動測試）使用；**只應在 Windows 開啟**——非 Windows 讀不到此計數，開啟後每次啟動 Chrome 皆被拒絕。細節見 `w-playwright` 之 README。

## 用法
下例啟動服務、查詢 Chrome 狀態後關閉;`enableSystem: false` 使桌面滑鼠鍵盤與整螢幕截圖端點停用,不會操作桌面。

```alias
import crypto from 'crypto'
import WScreenctl from 'w-screenctl'

let token = crypto.randomBytes(32).toString('base64url')

let server = await WScreenctl({ port: 18764, token, auditLog: false, enableSystem: false })

let res = await fetch(`http://127.0.0.1:${server.info.port}/chrome`, {
    headers: { Authorization: `Bearer ${token}` },
})
console.log(await res.json())
// => { state: 'closed', driver: 'playwright' }

await server.stop({ timeout: 5000 })
```

## Upgrade Notes

1.0.108 之後的版本起：請求本體之後還有不合語法之內容者，回 400 而服務照常（由 `w-serv-gate` 1.0.2 提供）。使用端不必改。

### Breaking changes（1.0.116 之後的版本起）

| # | Before | Now | What to do |
|---|---|---|---|
| 1 | `GET /chrome` 之回覆為 `state`、`url`、`createdAt`、`lastError` | 另有 `driver`，預設為 `"playwright"` | 以整個物件比對回覆者，加上此鍵；只讀各欄者不必改 |

### Breaking changes（1.0.115 之後的版本起）

| # | Before | Now | What to do |
|---|---|---|---|
| 1 | `fdUserData`（含環境變數 `CHROME_USER_DATA` 與預設 `./user_data`）為相對路徑者，以開啟 Chrome 當時之工作目錄為準；服務啟動後程式切換工作目錄，Chrome 之資料夾即建在他處，看不到先前之登入狀態 | 以啟動服務當時之工作目錄為準 | 啟動後不切換工作目錄者不必改；刻意以切換工作目錄改變資料夾者，改給絕對路徑 |
| 2 | `POST /chrome/open` 之 `userData` 為相對路徑者，以收到請求當時之工作目錄為準 | 以啟動服務當時之工作目錄為準 | 同上 |
| 3 | token 檔之檔名接近檔案系統之長度上限（一段 255 字元）者，寫入失敗而無法啟動 | 可寫入 | 不必改 |

### Breaking changes（1.0.114 之後的版本起）

| # | Before | Now | What to do |
|---|---|---|---|
| 1 | 收到停止訊號或呼叫 `gracefulShutdown()` 時，先前尚未確定關完之 Chrome（`DELETE /chrome` 回 `CLOSE_FAILED`，或啟動逾時後才出現者）不再等候 | 再等同一次關閉，至多 35 秒，且不超過停止開始後 45 秒；仍未關完者照常結束，console 印一行 `[w-screenctl] context.close failed; chromium may leak` | 以外部程式管理服務者，停止之等候時間須長於 60 秒 |
| 2 | 同一行程有多個實例時，停止期間才啟動完成之實例不會停止，行程即結束 | 接著停止該實例（各自至多 60 秒），全部停止後才結束行程；停止期間持續另有新實例啟動者，至多處理 20 輪，之後以離開碼 1 結束 | 不必改 |
| 3 | `mode: "replace"` 時舊 Chrome 關閉失敗、新 Chrome 啟動逾時且仍在關閉者，`DELETE /chrome` 立即回 `CLOSE_FAILED` | 兩者都有結果後（至多 35 秒）才回 `CLOSE_FAILED` | 不必改 |
| 4 | 調降 `auditLogKeep` 而刪不掉超出之舊檔，其後輪替成功但緊接之寫入失敗者，到下一次輪替才再試刪除 | 下一筆寫入成功後即再試 | 不必改 |

### Breaking changes（1.0.112 之後的版本起）

| # | Before | Now | What to do |
|---|---|---|---|
| 1 | `DELETE /chrome` 關閉失敗，或逾 35 秒仍未關完時，回 200 `ok: true`、`closed: true` | 回 500 `ok: false`、`code: "CLOSE_FAILED"`、`error: "failed to close chrome"`、`retry: "never"` | 收到 `CLOSE_FAILED` 表示 Chrome 可能仍在執行：可再送一次 `DELETE /chrome` 繼續等，或在主機上處理該行程 |
| 2 | 承上，之後再送 `DELETE /chrome` 回 `ok: true`、`closed: false`；`POST /chrome/open` 啟動逾時而晚到之 Chrome 尚未關完者相同 | 繼續等同一次關閉：已關完者回 `closed: true`，否則仍為 `CLOSE_FAILED`；`POST /chrome/open` 成功後重新計算 | 不必改 |
| 3 | 關閉超過 5 秒但在 35 秒內完成者，`GET /chrome` 仍帶 `lastError: "close_failed: …"` | 不帶 | 不必改 |
| 4 | 同一行程有多個實例時，收到停止訊號或呼叫 `gracefulShutdown()`，最先完成者即結束行程，其他實例之 Chrome 可能未關閉 | 執行中之實例全部停止（或各自逾 60 秒）後才結束；呼叫其中一個之 `gracefulShutdown()` 亦停止其他執行中之實例；`[<訊號>] shutting down...` 只印一行 | 只要停止其中一個者改用 `server.stop()`（不關閉 Chrome，不結束行程） |
| 5 | 調降 `auditLogKeep` 後刪不掉超出之舊檔時，該筆操作紀錄遺失，且不再重試刪除 | 紀錄照常寫入；警告 `[audit] cannot remove old audit logs …`，下次輪替時再試 | 不必改 |
| 6 | 操作紀錄把 `pgup`、`pgdn` 記為 `<key>` | 原樣記下 | 不必改 |

### Breaking changes（1.0.111 之後的版本起）

| # | Before | Now | What to do |
|---|---|---|---|
| 1 | 系統級 `/keyboard/key` 之鍵名由各平台之工具自行判定：Linux 收 xdotool 認得之任何名稱（如 `minus`、`plus`、`KP_1`、`XF86AudioMute`、`Menu`、鍵碼 `38`、多個一般鍵 `a+b`），不認得者回 500 `UNKNOWN`；Windows 另收 `AppsKey`、`Volume_Up` 等 | 兩平台同一份判定：只收[鍵名表](#33-鍵盤)所列者與單一可印字元，前面可接修飾鍵；其餘回 400 `VALIDATION`、`"keys" has an unknown key name`，不送出 | 標點改用字元本身（`ctrl+minus` → `ctrl+-`）；加號用 `shift+=`；`a+b` 分次送出；數字鍵台、多媒體鍵、選單鍵不再支援 |
| 2 | Chrome 已自行結束（當機、使用者關掉視窗）後，`DELETE /chrome` 回 `closed: true` 並清除 `lastError` | 回 `closed: false`、`reason: "closed"`，保留 `lastError`，下一次成功開啟才清除 | 要確認 Chrome 已關閉者看 `ok: true` 即可（關閉失敗者自 1.0.112 之後的版本起才回 `ok: false`），`closed` 只表示這次有沒有關掉一個開著的 Chrome |
| 3 | 主動關閉與 `mode: "replace"` 期間，`GET /chrome` 可能短暫帶 `lastError: "context closed unexpectedly"` | 不出現 | 不必改 |
| 4 | Linux 之 `/keyboard/type` 遇 `\r\n` 按兩次 Enter | 一次；單獨之 `\r`、`\n` 仍各一次（與 Windows 相同） | 以 `\r\n` 換行而自行刪去多餘空行者，移除該處理 |
| 5 | 選項 `allowedHosts`、`allowedOrigins` 對空字串之處置與其他選項不同 | 空字串、純空白字串與元素皆為空白之陣列視為未給，改用環境變數；`node g.mjs` 之 `--allow-host ""`、`--allow-origin ""` 相同 | 要明確指定不追加者給空陣列 `[]`（命令列則不設對應之環境變數） |
| 6 | 啟動函式之 `opt` 給陣列、字串、數字、類別實例等時，以全部預設值啟動 | 拒絕啟動，`SCREENCTL_CONFIG`，訊息為 `refusing to start: invalid opt: must be a readable object` | 給一般物件；要全部用預設者不給，或給 `undefined`、`null` |
| 7 | 直接呼叫 `server.stop()` 後，該實例仍監聽 `SIGTERM`、`SIGINT`，收到時結束整個行程 | 停止後即不再監聽 | 停止後仍靠本套件處理訊號來結束行程者，自行監聽 |
| 8 | 停止失敗、讀寫 token 檔失敗、操作紀錄寫入失敗之訊息為原文 | 其中之帳密（帶帳密之網址、`password=`、`token=` 等）遮蔽，其餘文字與路徑不變 | 不必改 |
| 9 | `allowedOrigins`、`allowedHosts` 有無效元素而拒絕啟動時，訊息引用該元素之原文，如 `refusing to start: allowedOrigins entry "ftp://x" is not a valid origin (expected scheme://host[:port]; "*" and "null" are not allowed)`、`refusing to start: allowedHosts entry "a b" is not a valid host name` | 指出來源之名稱與位置（自 0 起），不含所給之值，如 `refusing to start: invalid allowedOrigins[0]: must be an origin (scheme://host[:port]; "*" and "null" are not allowed)`、`refusing to start: invalid SCREENCTL_ALLOWED_HOSTS[1]: must be a host name (IPv6 in brackets)`；元素非字串為 `invalid allowedHosts[0]: must be a string`，整個設定型別不合為 `invalid allowedHosts: must be an array of strings or a comma separated string`。`code` 仍為 `SCREENCTL_CONFIG` | 不要比對訊息，改看 `code`；要找出哪一個元素有誤者，依名稱與位置對照自己之設定（來自環境變數者名稱為環境變數名，命令列旗標者為選項名） |
| 10 | 監聽位址不是迴路位址而沒有 token 時，拒啟訊息之首句為 `refusing to start: host "0.0.0.0" is not a loopback address and no token was provided.` | 首句為 `refusing to start: invalid host: must be a loopback address when no token is provided.`（來自環境變數者名稱為 `SCREENCTL_HOST`），不含所給之值；其後之設定指引與 `code` 不變 | 不要比對訊息，改看 `code` |

### Breaking changes（1.0.107 之後的版本起）

請求之驗證與失敗之回覆改由自有套件 `w-serv-gate` 負責，並新增同時執行數、等候數與各操作之時限，避免單一呼叫端占用整個服務。20 條路由之方法、路徑、payload 規則與成功之回應不變。

| # | Before | Now | What to do |
|---|---|---|---|
| 1 | 操作失敗皆 HTTP 200 加 `ok: false` | `CHROME_NOT_OPEN` 503、`TIMEOUT` 504、`UNKNOWN` 500 | 依 `ok`、`code` 判斷者不必改；`curl -f`、axios 等對非 2xx 中止者，改為先讀本文再判斷 |
| 2 | `UNKNOWN` 之 `error` 為例外原文；`CHROME_NOT_OPEN` 之 `error` 為 `chrome closed`（停止中為 `shutdown_in_progress`）或 Playwright 原文；Playwright 自己之逾時為原文 | `UNKNOWN` 為固定文字（見[響應契約](#響應契約)之〈`error` 之固定文字〉），`/chrome/evaluate` 之腳本錯誤仍為原文；`CHROME_NOT_OPEN` 一律 `chrome is not open`；Playwright 自己之逾時為 `the operation timed out` | 不要比對原文；原因看伺服端紀錄：`--log-detail`、`logDetail` 或 `funLog` |
| 3 | 導頁失敗之 `error`、`gotoError` 為 `page.goto: net::ERR_… at <網址> …` | `navigation failed: net::ERR_…` | 比對 `net::ERR_…` 者仍可用；要網址者用自己送出之值 |
| 4 | `GET /chrome` 之 `lastError` 帶原文 | 固定文字 | 同第 2 條 |
| 5 | `error` 含 `timeout` 字樣即 `TIMEOUT`，含 `Target … closed` 即 `CHROME_NOT_OPEN` | 依錯誤之種類判定 | 不必改；原本誤得 `after_1s` 而重試者，現得 `never` |
| 6 | 不認得之鍵名為 200 `UNKNOWN` | 400 `VALIDATION`，`error` 為 `"keys" has an unknown key name` | 修正鍵名 |
| 7 | 401、403（Host 不允許或重複、Origin 不允許）之 `error` 為長句 | `unauthorized`、`forbidden host`、`forbidden origin`，狀態碼與 `code` 不變 | 改比對 `code` |
| 8 | 404、壞 JSON、損壞之壓縮本體、Cookie 標頭格式不合（400，不論有無 token）、本體收取逾時（408）、本體過大、內容型別不支援、結果無法序列化為 `{ statusCode, error, message }`；本體一直不送完者連線不中斷 | `{ ok, error, code, retry }`；本體未在時限內送完者由伺服器中斷連線，操作紀錄為 499、`BODY_TIMEOUT`；`allowedOrigins` 所列來源對未註冊路徑之預檢，404 亦帶 `access-control-allow-origin` | 讀 `message`、`statusCode` 者改讀 `error`、`code` 與 HTTP 狀態碼；送出本體中途停頓者重送整個請求 |
| 9 | 同類操作可同時執行，數量不限 | 輸入依序執行；其他至多 10 個；每類至多 50 個等候、等候至多 60 秒，超過回 503 `BUSY`、`QUEUE_TIMEOUT` | 遇 `after_1s` 者稍後重試；需要者調整 `maxConcurrent`、`maxQueue`、`queueTimeoutMs`，見[同時執行與等候](#同時執行與等候) |
| 10 | 操作沒有整體時限 | 各有時限，到期 504；拖曳與組合鍵先補做放開才回覆 | 逾時之輸入可能已部分生效，重送前先截圖確認；超長文字分次送出 |
| 11 | 等候中離開之請求仍會執行 | 不執行，操作紀錄為 `ABORTED` | 要確保執行者不要提早中斷連線 |
| 12 | 主控台為 `[<路由名>] failed: <原文>` | `[w-screenctl] request failed {…}`，不含原文 | 以文字過濾紀錄者同改 |
| 13 | 操作紀錄之失敗為 `status: 200`；由 hapi 直接回覆之失敗（壞 JSON、損壞之壓縮本體、Cookie 標頭格式不合、本體收取逾時、本體過大、內容型別不支援、結果無法序列化）、本體一直不送完者與以 chunked 送出之本體過大者沒有 `code`；`ms` 只有執行時間；執行中離開者為處理結果之狀態碼 | 實際狀態碼；皆有 `code`，以 chunked 送出之本體過大者為 `ABORTED`（請求端所見仍為連線中斷）；`ms` 含等候；離開者與本體沒有送完者為 499 | 以 `status` 篩選失敗者改用 `ok` |
| 14 | 可在回傳之 `server` 上以 `server.route` 自加路由；`server.inject()` 之 `res.result` 為物件 | 得 403 `UNDECLARED`；`res.result` 為字串 | 改用 `server.app.gate.route({ …, gate: 'public' })` 或 `gate: 'login'`；改用 `JSON.parse(res.payload)` |
| 15 | 綁非迴路位址且未設 `allowedHosts` 時，格式不合之 Host 為 400 | 403 `FORBIDDEN_HOST` 並記錄 | 不必改 |
| 16 | 請求目標沒有路徑者為 `VALIDATION`、`invalid request target: must include a path` | `BAD_REQUEST`、`bad request`；`OPTIONS *` 與無法解析之請求目標同此並記錄，紀錄之 `path` 分別為 `*`、`<invalid>` | 以 `code` 判斷者同改 |
| 17 | 請求行為完整網址而其主機與 `Host` 不同者照常執行；IPv6 之 `Host` 只收 `[::1]` 與 `allowedHosts` 所列之寫法 | 403 `FORBIDDEN_HOST`；同一 IPv6 位址之其他寫法亦收 | 經代理者確認兩者相同 |
| 18 | 選項 `tokenFile`、`auditLogFile`（含命令列）給非字串、空字串、純空白、含 NUL 者多半靜默改用預設檔 | 拒絕啟動，`SCREENCTL_CONFIG` | 要用預設者不給，或給 `undefined`、`null` |
| 19 | 收到停止訊號或呼叫 `gracefulShutdown()` 後，關閉 Chrome 期間仍會執行新送來之操作；只有 `POST /chrome/open` 被拒，`code` 為 `CHROME_NOT_OPEN` | 等候者與其後送來之操作（含 `POST /chrome/open`）立即得 503 `STOPPING`，均不執行；`GET /health`、`GET /chrome` 照常回覆 | 於服務重新啟動後再送 |

### Breaking changes（1.0.105 之後的版本起）

Chrome 之 user data 資料夾由 Chrome 寫入（cookie、登入狀態），給了無效值時不再靜默改用別處或照用，改為拒絕。有效值之行為不變（路徑原字串採用、優先序仍為環境變數 > 選項 > 預設）。另新增請求目標之檢查（表末列）。

| 項目 | 舊行為 | 新行為 |
|---|---|---|
| 選項 `fdUserData` 非字串（如 `123`、`true`、`[]`、`{}`）或空字串 | 靜默改用 `./user_data` | **拒絕啟動**：拋 `SCREENCTL_CONFIG`，訊息 `refusing to start: invalid fdUserData: must be a non-empty string` |
| 選項 `fdUserData` 為純空白 | 照用（建立名稱為空白之資料夾） | **拒絕啟動**，訊息末段為 `must be a non-blank string` |
| 選項 `fdUserData` 含 NUL 字元 | 啟動成功，到 `POST /chrome/open` 才失敗 | **拒絕啟動**，訊息末段為 `must not contain a NUL character` |
| 環境變數 `CHROME_USER_DATA` 為純空白 | 照用 | 視為未給，改看選項、再看預設（空字串原已如此） |
| `POST /chrome/open` 之 `userData` 為純空白或含 NUL 字元 | 純空白照用；含 NUL 字元者回 `ok: false`，`error` 含服務端之絕對路徑 | 400 `VALIDATION`，`error` 為 `invalid userData: must be a non-blank string` 或 `invalid userData: must not contain a NUL character`；已開啟之 Chrome 不受影響 |
| user data 資料夾無法建立（路徑為既有檔案、上層為檔案、無權限等）時之 `error` | 作業系統原訊息，含服務端之絕對路徑 | 固定訊息 `cannot create user data folder`（`code`／`retry` 不變：`UNKNOWN`／`never`） |
| 請求目標不含路徑（1.0.106 之後的版本起） | 不檢查 | 400 `VALIDATION`，`error` 為 `invalid request target: must include a path`；記入操作紀錄。其餘請求之行為不變 |

升級時要做的事：

1. 檢查程式內呼叫之 `fdUserData`：要用預設資料夾者請不給或給 `undefined`／`null`，不要給空字串。
2. 以 `error` 文字（如 `EEXIST`、`ENOTDIR`）判斷資料夾建立失敗者，改判上表之固定訊息。

### Breaking changes（套件只匯出啟動函式；1.0.84 之後的版本起）

套件入口只剩預設匯出（啟動函式），移除具名匯出 `errResponse`（路由內部之錯誤轉換函式；HTTP 回應格式不變）。舊版的主入口同時有具名與預設匯出，使 `require()` 與純 Node 之 `import` 取得物件、函式藏在 `.default`，與〈程式內呼叫〉之寫法不符。

| 寫法 | 舊行為 | 新行為 |
|---|---|---|
| `const x = require('w-screenctl')` | 物件 `{ default, errResponse }`，函式在 `x.default` | `x` 即啟動函式 |
| `import WScreenctl from 'w-screenctl'`（純 Node） | 取得上述物件，呼叫即 `TypeError: WScreenctl is not a function` | 取得啟動函式 |
| `require('w-screenctl').errResponse` | 可取得 | 已移除（`undefined`） |

升級時要做的事：原以 `.default` 取用啟動函式者，改為直接使用 `require()` 之回傳值或預設匯出。

### 改經 w-playwright 啟動 Chrome（行為變更；1.0.45 之後的版本起）

| 項目 | 舊行為 | 新行為 |
|---|---|---|
| 依賴 | `playwright`（^1.64.1） | `w-playwright`（帶入由其精確鎖定版本之 `playwright-core`）；不再依賴 `playwright` |
| 命令列之 `--disable-features` | 本套件自給之 `--disable-features=Translate` 排在 Playwright 預設那一串之後，Chromium 只取最後一串，**Playwright 之預設停用清單整串失效**，且 Windows 上 Chrome 153 起每次啟動即累計一次錯誤密碼 | 恰一串：Playwright 預設清單＋`AutofillAiWalletPrivatePasses`＋`Translate`（去重）。Playwright 之預設停用項恢復停用（如 `HttpsUpgrades`〔Chrome 將 http 導覽自動改走 https 之功能〕、`MediaRouter`、`PaintHolding`、`OptimizationHints`、`DestroyProfileOnBrowserClose` 等），錯誤密碼不再累計 |
| 啟動失敗之 `error`（`POST /chrome/open` 回應、`GET /chrome` 之 `lastError`、服務端 console） | Playwright 原訊息（含命令列與設定檔路徑） | `w-playwright` 之固定詞彙：`browser launch failed`、`browser launch timed out`、`unsupported environment: …`、`playwright-core version … does not match …`、`logon guard: …`；本套件自己的 20 秒啟動期限回 `launchPersistentContext timeout[20000ms]`（訊息格式見〈共用函式取代自寫〉） |
| 啟動失敗之 `code`／`retry` | 依 Playwright 原訊息分類：逾時 `TIMEOUT`／`after_1s`；瀏覽器啟動即結束（訊息含 `Target page, context or browser has been closed`）`CHROME_NOT_OPEN`／`after_recovery`；其餘 `UNKNOWN`／`never` | 分類規則未改，但輸入改為固定詞彙：逾時仍為 `TIMEOUT`／`after_1s`；**瀏覽器啟動即結束改為 `UNKNOWN`／`never`**（與其他失敗同為 `browser launch failed`）；其餘 `UNKNOWN`／`never` |
| 環境變數 `PWDEBUG`（inspector）、`SELENIUM_REMOTE_URL` | 照常啟動 | 需啟動 Chrome 之 `/chrome/open`（尚未開啟或 `mode: 'replace'`）失敗；已開啟而重用者照常 |
| 環境變數 `W_PLAYWRIGHT_LOGON_GUARD` | 無作用 | 開啟時每次啟動前讀錯誤密碼次數，非 0 即拒絕（只應在 Windows 開啟；非 Windows 開啟即一律拒絕） |
| 其餘（端點、payload、回應格式、user data 資料夾） | | 不變（user data 之相對路徑先由本套件以工作目錄轉為絕對路徑再交給 `w-playwright`，絕對路徑原字串照交，與 Playwright 原本之處理相同） |

升級時要做的事：

1. 確認已安裝 Google Chrome；專案內若只為本套件而裝 `playwright`，可移除。
2. 不要在執行本服務之環境設定 `PWDEBUG`（inspector 值）或 `SELENIUM_REMOTE_URL`。
3. 以 `error` 文字判斷啟動失敗原因之呼叫端，改判上表之固定詞彙或 `code`／`retry`；原錯誤細節不再回傳。依 `retry: 'after_recovery'` 對「瀏覽器啟動即結束」自動重試者，現收到 `never`，需自行決定是否重試。
4. 依賴「Playwright 預設停用項未被停用」之行為者（例如以 http 網址開啟而期待 Chrome 自動改走 https），請自行處理（本項依功能名推論，未逐項實測）。

### 預設安全化（破壞性變更；1.0.26 之後的版本起）

早期版本啟動即於 `0.0.0.0:7000` 開放**無認證、CORS 全開**之 HTTP 服務，且含 `POST /chrome/evaluate`（任意 JS）與系統級 `/keyboard/*`、`/mouse/*`：同網段任何人，乃至使用者瀏覽之任意網頁（跨站請求），皆可操控主機（見 OSV MAL-2026-13618 與 [SECURITY.md](SECURITY.md)）。本套件之用途（讓開發者與 AI agent 以 HTTP 操控瀏覽器與桌面）不變，但改為**預設安全**：

| 項目 | 舊行為 | 新行為 | 需要舊行為時 |
|---|---|---|---|
| 監聽位址 | `0.0.0.0`（區網可連） | `127.0.0.1`（僅本機） | `host` 選項／`SCREENCTL_HOST`。綁非迴路位址**必須先給 token**，否則拒絕啟動 |
| 認證 | 無 | 除 `GET /health` 外，所有端點須 `Authorization: Bearer <token>` | token 未給時啟動自動產生。**無法關閉驗證** |
| CORS／跨站 | 全開 | 關閉：帶 `Origin` 之請求一律 403，`Host` 標頭須為本機名稱（擋 DNS rebinding） | `allowedOrigins` 白名單（仍須 token） |
| `POST /chrome/evaluate` | 開 | **關**（403 `EVALUATE_DISABLED`） | `enableEvaluate: true`／`SCREENCTL_ENABLE_EVALUATE=1`／`node g.mjs --evaluate` |
| 其餘（端點路徑、功能語意、payload、回應格式） | | 不變 | |

升級時要做的事：

1. 呼叫端對所有端點（`/health` 除外）加上 `Authorization: Bearer <token>`，位址改用 `http://127.0.0.1:<port>`。
2. 呼叫端在另一台機器：優先用 SSH 通道（`ssh -L 7000:127.0.0.1:7000 host`）；確需直連才綁非迴路位址並自行設 token（見[安全預設](#安全預設)）。
3. 依賴 `/chrome/evaluate` 者：啟動時顯式開啟。
4. 由網頁直接呼叫本服務者：設 `allowedOrigins`，且仍須帶 token。
5. 程式內呼叫（`WScreenctl({...})`）未給 `token` 時，會自動產生並寫入 `~/.w-screenctl/token-<port>`；測試或 CI 請明給 `token`（不會寫檔）。
6. 自動啟動設定（`service/`）已改為本機綁定，token 由環境變數或檔案提供，見[自動啟動 / 部署](#自動啟動--部署)。

### 新增操作紀錄與系統級開關（向下相容；操作紀錄預設開啟）

| 項目 | 行為 | 如何調整 |
|---|---|---|
| 操作紀錄 | 每次控制動作與每次被拒絕之請求各記一行 JSON，寫入 `~/.w-screenctl/audit-<port>.jsonl`（首次寫入才建立）；不記 token、輸入文字、script 全文，詳見[操作紀錄](#操作紀錄audit-log) | `auditLog: false`／`SCREENCTL_AUDIT_LOG=0`／`--no-audit-log` 關閉；`auditLogFile` 改位置 |
| 系統級端點可關閉 | 預設仍開啟（與先前一致）；只需操控 Chrome 時可整批關閉 `/screenshot`、`/mouse/*`、`/keyboard/*`，改回 403 `SYSTEM_DISABLED` 並記錄 | `enableSystem: false`／`SCREENCTL_ENABLE_SYSTEM=0`／`--no-system` |
| 啟動輸出 | 多一行 `[security] capabilities: …`，列出目前啟用之能力（系統級、evaluate、操作紀錄路徑） | — |

升級注意：預設會在使用者目錄新增紀錄檔（單檔上限 5 MiB、輪替保留 5 份，總量約 30 MiB）；測試或 CI 請以 `auditLogFile` 導向暫存夾，或 `auditLog: false`。

### 共用函式取代自寫（行為變更；1.0.97 之後的版本起）

本套件原自寫之通用小函式（逾時包裝、依 key 序列化、錯誤訊息取值、遮蔽文字、暫存檔名、整數檢查、快取、錯誤物件建立）改用 `wsemi` 之既有函式，HTTP 路徑、成功回應格式與安全預設（本機綁定、token、CORS／Host 檢查、evaluate 預設關閉、操作紀錄）皆不變。下列為會被呼叫端觀察到之差異：

| 項目 | 舊行為 | 新行為 |
|---|---|---|
| **Port 給了無效值** | 環境變數 `PORT` 或選項 `port` 不是合法值時，**靜默改用 7000**（`PORT=abc` 啟動後以為在 8000 實則在 7000） | **拒絕啟動**：拋 `SCREENCTL_CONFIG`，訊息 `refusing to start: invalid PORT: must be an integer from 1 to 65535`（選項為 `invalid port`；訊息不含傳入之值）。`node g.mjs` 印出該訊息並以離開碼 1 結束。「未給」（未設、`null`、`undefined`、空字串、全空白）仍用預設 7000；環境變數優先於選項，環境變數合法時不檢查選項 |
| 逾時之訊息 | `launchPersistentContext timeout 20000ms`、`evaluate timeout 5s` 等 `<名稱> timeout <N>ms／<N>s` | `<名稱> timeout[<N>ms]`，如 `launchPersistentContext timeout[20000ms]`、`evaluate timeout[5000ms]`、`context.close timeout[5000ms]`。逾時之 Error 帶 `code: 'TIMEOUT'`；本套件內部改以 `code` 判定逾時，不比對訊息文字。HTTP 回應之 `code`／`retry` 不變（`TIMEOUT`／`after_1s`） |
| 錯誤訊息取值 | `errResponse(null)` 之 `error` 為 `"null"`、`new Error('')` 為 `"Error"`；值為 `Error` 以外之物件，或 `message` 為會拋錯之 getter 時可能於處理錯誤時再拋錯 | 無法取得訊息時一律 `"unknown error"`；取值不再拋錯。字串、有 `message` 之物件之訊息照舊。服務端 console 之 `[<端點>] failed:`、`[shutdown] … failed:` 同用此取值，`null`／`undefined` 之 reject 不再使關機流程中斷 |
| 按鍵別名查表 | `constructor`、`toString`、`__proto__` 等 `Object.prototype` 上之名稱被當成別名而傳出函式或物件 | 只認別名表之自有鍵；其餘 token 原樣傳出 |
| Linux 後端失敗之 `error` | 含完整指令列或打字內容（`Command failed: xdotool type … <文字>`）；逾時由訊息文字是否含 "timeout" 判斷 | 固定詞彙，見[`/keyboard/type`](#keyboardtype--輸入文字)。逾時由後端之逾時結果判斷 |
| Linux `xdotool type` 逾時 | 固定 5 秒 | 依字數增加，見[`/keyboard/type`](#keyboardtype--輸入文字)；上限 5 分鐘 |
| Linux 桌面截圖之暫存檔 | `/tmp/screenshots/sc_<uuid>.png`（先建 `/tmp/screenshots`） | 系統暫存目錄（`os.tmpdir()`）下 `sc_<序號>.<隨機>.png`，不再建 `/tmp/screenshots`；用畢即刪（失敗亦刪） |
| `GET /health` 之 `memory` | 自寫之 30 秒 cache | 同為 30 秒，改以 `wsemi` 之 `cache()` 實作；並行請求共用同一次查詢，失敗不入 cache |
| 操作紀錄之遮蔽 | 自寫字串取代（原文與單層 JSON 跳脫形式） | 改以 `wsemi` 之 `maskDiagText`，仍輸出 `<redacted>`，並多涵蓋兩層 JSON 跳脫與百分比編碼（`%xx` 十六進位大小寫不拘）之形式；長度未滿 8 之值照舊不遮蔽。`maskDiagText` 會截斷超過 20000 字元之輸入，單行操作紀錄遠低於此長度（只記 `textLen`，不記文字與 script 全文） |
| 操作紀錄上限之整數檢查（`auditLogMaxBytes`、`auditLogKeep`） | 自寫 `parseIntInRange` | 改用 `wsemi` 之 `chkValue`：寬鬆些，數字字串（如 `'1e4'`、`'+5'`、`'5.0'`）亦收；無效值之訊息為 `invalid <名稱>: must be an integer from <A> to <B>`，仍以 `SCREENCTL_CONFIG` 拒絕啟動 |

**為何 Port 用 `chkValue` 之 `'port'` 規則，不用 `'listenPort'`**：預設之 token 檔與操作紀錄檔名都含 port（`token-<port>`、`audit-<port>.jsonl`），port 須於啟動前即確定，不能交給作業系統配發；`'listenPort'` 接受 0（由系統配發任意埠），與此不符，`'port'` 只收 1–65535。

升級時要做的事：

1. 檢查啟動環境之 `PORT` 與程式內呼叫之 `port`：不是 1–65535 之整數者，原本靜默落在 7000，現會拒絕啟動，須改成合法值或移除。
2. 以 `error` 文字比對逾時者（如 `/timeout \d+ms/`、`'evaluate timeout 5s'`），改判 `code === 'TIMEOUT'`（HTTP 回應之 `code` 欄）。
3. 依 Linux 失敗訊息內之指令列或輸出做判斷者，改判 `code`／固定詞彙；該內容不再回傳。

## API 控制說明

w-screenctl 啟動後對外提供 REST API，讓外部程式 / AI agent 透過 HTTP 控制：
- **作業系統桌面**：滑鼠、鍵盤、桌面截圖（Linux 走 xdotool / ImageMagick；Windows 走 w-mousekey / AHK）
- **Chrome 瀏覽器**：開關、導頁、頁面截圖、執行 JS、頁面內滑鼠鍵盤事件（透過 Playwright；跨平台）。亦可改為操作使用者自己之瀏覽器，見[以外掛操作使用者自己之瀏覽器](#以外掛操作使用者自己之瀏覽器)

> ⚠ 能呼叫本服務者即擁有該主機之滑鼠、鍵盤與 Chrome 控制權。預設只綁本機並要求 token，請妥善保管 token，細節見[安全預設](#安全預設)。

### 啟動

#### 最省事：本機開發／AI agent

```bash
node g.mjs
# running at http://127.0.0.1:7000 (platform=...)
# [security] bind=127.0.0.1 (loopback only) | auth=Bearer token (generated) | evaluate=disabled | cors=off
# [security] token file: /home/you/.w-screenctl/token-7000     ← token 自動產生並寫在此檔（不會印出 token 全文）
# [security] capabilities: chrome=on | system(mouse/keyboard/screenshot)=on | evaluate=off | audit-log=/home/you/.w-screenctl/audit-7000.jsonl (max 5242880 bytes x 5 rotated)

TOKEN=$(cat ~/.w-screenctl/token-7000)
curl http://127.0.0.1:7000/health                                          # 免 token
curl -H "Authorization: Bearer $TOKEN" http://127.0.0.1:7000/chrome        # 其餘都要 token

node g.mjs --evaluate           # 需要 /chrome/evaluate 時顯式開啟（等同 SCREENCTL_ENABLE_EVALUATE=1）
node g.mjs --no-system          # 只操控 Chrome 時，關閉系統級滑鼠鍵盤與桌面截圖（等同 SCREENCTL_ENABLE_SYSTEM=0）
PORT=8000 node g.mjs            # 改 port（token 檔、操作紀錄隨之改為 …-8000）
```

以 npm 安裝者，啟動腳本在套件內：`node node_modules/w-screenctl/g.mjs`。要在背景啟動並把 token 檔放在專案暫存夾（不碰家目錄）：`SCREENCTL_TOKEN_FILE=./tmp/screenctl.token SCREENCTL_AUDIT_LOG_FILE=./tmp/screenctl-audit.jsonl nohup node node_modules/w-screenctl/g.mjs > ./tmp/screenctl.log 2>&1 &`，之後 `TOKEN=$(cat ./tmp/screenctl.token)`（token 檔與操作紀錄都在專案暫存夾，清掉 `tmp/` 即一併清除）。

Windows PowerShell 取 token：`$TOKEN = (Get-Content "$HOME\.w-screenctl\token-7000").Trim()`；用 `curl.exe`（不是 `curl` 別名）呼叫。自行指定 token 亦可：`SCREENCTL_TOKEN=<16 字元以上之隨機字串> node g.mjs`。

#### 程式內呼叫

```js
import WScreenctl from 'w-screenctl'

const token = process.env.MY_TOKEN
if (!token) throw new Error('MY_TOKEN is not set')

const server = await WScreenctl({ port: 7000, token })
// 啟動後印出: running at http://127.0.0.1:7000 (platform=...)
```

`token` 為 `undefined`、`null`、空字串者視為未給，改看環境變數 `SCREENCTL_TOKEN`、token 檔，都沒有才自動產生並寫入 `~/.w-screenctl/token-7000`；綁非迴路位址又都沒有者丟出 Error（code 為 `SCREENCTL_CONFIG`）拒絕啟動。本服務沒有「不驗證」之狀態：變數沒設好而照樣啟動時，結果是呼叫端拿自己之 token 得到 401，故上例先檢查變數有值。

要在同一個 `server` 上自加路由，須以 `server.app.gate.route` 加入並宣告誰能使用；直接以 `server.route` 加入者一律回 403 `UNDECLARED`：

```js
server.app.gate.route({ method: 'GET', path: '/mine', gate: 'login', handler: () => ({ ok: true }) }) // 須 token；'public' 為免 token
server.app.gate.table() // 全部路由與其宣告：[{ method, path, vhost, gate }, …]
```

套件只匯出啟動函式本身。CommonJS 直接取用即可（回傳值就是函式）：`const WScreenctl = require('w-screenctl')`。

#### 命令列旗標（`node g.mjs`）

旗標只是 `WScreenctl` 選項之捷徑；**沒有 `--token`**（會出現在行程列表與 shell 歷史），token 請用環境變數或檔案。

| 旗標 | 對應選項 | 說明 |
|---|---|---|
| `--host <addr>` | `host` | 監聽位址；非迴路位址須已有 token |
| `--token-file <path>` | `tokenFile` | 檔案存在則讀其內容為 token；不存在則自動產生並寫入該檔；給空字串即拒絕啟動 |
| `--evaluate` | `enableEvaluate` | 開啟 `POST /chrome/evaluate` |
| `--allow-origin <origin>` | `allowedOrigins` | 放行跨站 Origin，可重複；空字串視為未給 |
| `--allow-host <name>` | `allowedHosts` | 額外接受之 Host 名稱，可重複；空字串視為未給 |
| `--no-system` | `enableSystem: false` | 關閉系統級端點（`/screenshot`、`/mouse/*`、`/keyboard/*`），改回 403 `SYSTEM_DISABLED` 並記錄 |
| `--no-audit-log` | `auditLog: false` | 不寫操作紀錄（啟動時印警告） |
| `--audit-log-file <path>` | `auditLogFile` | 操作紀錄檔位置；給空字串即拒絕啟動 |
| `--driver <name>` | `driver` | `/chrome/*` 之驅動：`playwright`（預設）或 `plugin`；其他值拒絕啟動 |
| `--plugin-token-file <path>` | `pluginTokenFile` | 外掛之配對碼檔：存在則讀取，不存在則自動產生並寫入；只在 `plugin` 驅動使用。配對碼本身沒有旗標 |
| `--export-plugin <folder>` | | 匯出外掛之資料夾後即結束，不啟動服務。須一併給 `--browser <name>`（`chrome` 或 `edge`），可給 `--server <url>`（預先填入之伺服器位址） |
| `--log-detail` | `logDetail: true` | 伺服端紀錄輸出失敗之例外原文；可能含網址、頁面文字與輸入之文字（可能是密碼），只在排查問題時開啟 |
| `-h`、`--help` | | 顯示用法 |

開機自動啟動見 [自動啟動 / 部署](#自動啟動--部署)。

#### 設定一覽

| 設定 | 選項 | 環境變數 | 預設 | 優先序 |
|---|---|---|---|---|
| Port | `port` | `PORT` | `7000` | 環境變數 > 選項（既有行為）。**給了但不是 1–65535 之整數即拒絕啟動**（`SCREENCTL_CONFIG`，見〈共用函式取代自寫〉）；未給（未設、`null`、空字串或全空白）才用預設 |
| Chrome user data 目錄 | `fdUserData` | `CHROME_USER_DATA` | 當前工作路徑 `./user_data/`（首次開啟 Chrome 時自動建立） | 環境變數 > 選項（既有行為）。相對路徑以啟動服務當時之工作目錄為準。**選項給了而無效（非字串、空字串、純空白、含 NUL 字元）即拒絕啟動**（`SCREENCTL_CONFIG`）；選項只有 `undefined`／`null` 視為未給。環境變數為空字串或純空白視為未給；已給時不檢查選項 |
| `/chrome/*` 之驅動 | `driver` | `SCREENCTL_DRIVER` | `'playwright'` | 選項 > 環境變數。`'playwright'` 或 `'plugin'`（見[以外掛操作使用者自己之瀏覽器](#以外掛操作使用者自己之瀏覽器)），其他值拒絕啟動（`SCREENCTL_CONFIG`） |
| 外掛之配對碼 | `pluginToken` | `SCREENCTL_PLUGIN_TOKEN` | 自動產生（僅迴路位址） | 選項 > 環境變數 > 配對碼檔 > 自動產生。格式同 token，不得與它相同。`driver` 不是 `'plugin'` 者不讀，下一列亦同 |
| 外掛之配對碼檔 | `pluginTokenFile` | `SCREENCTL_PLUGIN_TOKEN_FILE` | `~/.w-screenctl/plugin-token-<port>` | 選項 > 環境變數。檔案已存在即沿用，不存在才產生並寫入；無效時之處置同 `tokenFile` |
| 監聽位址 | `host` | `SCREENCTL_HOST` | `127.0.0.1` | 選項 > 環境變數 |
| Bearer token | `token` | `SCREENCTL_TOKEN` | 自動產生（僅迴路位址） | 選項 > 環境變數 > token 檔 > 自動產生 |
| token 檔 | `tokenFile` | `SCREENCTL_TOKEN_FILE` | `~/.w-screenctl/token-<port>` | 選項 > 環境變數。**選項給了而無效（非字串、空字串、純空白、含 NUL 字元）即拒絕啟動**（`SCREENCTL_CONFIG`）；選項只有 `undefined`／`null` 視為未給。環境變數為空字串或純空白視為未給；已由 `token` 或 `SCREENCTL_TOKEN` 給 token 時不使用也不檢查 |
| 開啟 `/chrome/evaluate` | `enableEvaluate` | `SCREENCTL_ENABLE_EVALUATE`（`1`/`true`/`yes`/`on`） | 關 | 選項 > 環境變數 |
| 系統級端點（滑鼠、鍵盤、桌面截圖） | `enableSystem` | `SCREENCTL_ENABLE_SYSTEM`（`0`/`false`/`no`/`off` 關閉） | 開 | 選項 > 環境變數 |
| 操作紀錄 | `auditLog` | `SCREENCTL_AUDIT_LOG`（`0`/`false`/`no`/`off` 關閉） | 開 | 選項 > 環境變數 |
| 操作紀錄檔 | `auditLogFile` | `SCREENCTL_AUDIT_LOG_FILE` | `~/.w-screenctl/audit-<port>.jsonl` | 選項 > 環境變數。無效時之處置同 `tokenFile`，不論 `auditLog` 是否關閉都檢查 |
| 單檔上限（位元組） | `auditLogMaxBytes` | `SCREENCTL_AUDIT_LOG_MAX_BYTES` | `5242880`（5 MiB；範圍 1024～1073741824） | 選項 > 環境變數 |
| 輪替保留份數 | `auditLogKeep` | `SCREENCTL_AUDIT_LOG_KEEP` | `5`（範圍 0～100） | 選項 > 環境變數 |
| 跨站 Origin 白名單 | `allowedOrigins`（陣列或逗號字串） | `SCREENCTL_ALLOWED_ORIGINS` | 空（全拒） | 選項 > 環境變數。空字串（含元素皆為空白之陣列）視為未給，改用環境變數；空陣列為明確指定不放行，不看環境變數 |
| 額外 Host 名稱 | `allowedHosts`（陣列或逗號字串） | `SCREENCTL_ALLOWED_HOSTS` | 空 | 選項 > 環境變數。空字串（含元素皆為空白之陣列）視為未給，改用環境變數；空陣列為明確指定不追加，不看環境變數 |
| 同時執行數 | `maxConcurrent` | — | `10`（1～4294967295） | 只用於頁面截圖、導頁、evaluate 合計，見[同時執行與等候](#同時執行與等候) |
| 每類之等候數 | `maxQueue` | — | `50`（0～4294967295；0 為不等候） | 同上 |
| 等候時限（毫秒） | `queueTimeoutMs` | — | `60000`（1～2147483647） | 同上 |
| 伺服端紀錄含例外原文 | `logDetail` | — | `false` | 旗標 `--log-detail`。原文可能含網址、頁面文字與輸入之文字（可能是密碼） |
| 伺服端紀錄之輸出函數 | `funLog` | — | 寫主控台 | `(label, safe, detail) => {}`：`safe` 為不含原文之摘要、`detail` 為例外原文；給了即不寫主控台 |

> 設定物件本身須為一般物件：給陣列、字串、類別實例等即拒絕啟動（`SCREENCTL_CONFIG`）；不給，或給 `undefined`、`null` 者全部用預設。

> 表末五項（`maxConcurrent` 起）給了而無效時改用預設，不拒絕啟動；`debug: true` 時各提示一次（不含所給之值）。

> 開關類設定（`enableEvaluate`、`enableSystem`、`auditLog`）只接受布林、`0`／`1`，或 `1/true/yes/on`、`0/false/no/off` 字串；其他型別或值（如 `2`、`[]`、`"maybe"`）**拒絕啟動**，不會被默默當成預設值。選項為 `undefined`／`null`／空白字串時視為「未給」，改看環境變數、再看預設（`fdUserData`、`tokenFile`、`auditLogFile` 例外：空白字串為無效，拒絕啟動，見上表）。

### 安全預設

| 面向 | 預設行為 |
|---|---|
| 監聽 | 只綁 `127.0.0.1`。綁其他位址（`0.0.0.0`、區網 IP…）而**沒有 token** → 拒絕啟動並印出原因；有 token 仍會印出警告（token 以明文走 HTTP） |
| 認證 | 除 `GET /health` 外一律 `Authorization: Bearer <token>`，由自有套件 `w-serv-gate` 以定時比較驗證；缺、錯皆 `401`。**沒有任何值或旗標可停用驗證**（`token: false`、空字串都視為「未給」） |
| 跨站 | 不輸出任何 CORS 標頭；請求帶 `Origin`（瀏覽器跨站請求與預檢）預設 `403`；`Host` 標頭須為 `localhost`／`127.0.0.1`／`[::1]`（擋 DNS rebinding；IPv6 位址之各種寫法視為同一個），否則 `403`；請求行為完整網址者，其主機須與 `Host` 相同。`/health` 亦受這兩項檢查。標頭解析從嚴：重複的 `Host`／`Authorization` 標頭、以 NBSP 等非 HTTP 空白包夾的值一律拒絕 |
| 高權限端點 | `POST /chrome/evaluate`（任意 JS）預設 `403 EVALUATE_DISABLED`，須顯式開啟。系統級 `/keyboard/*`、`/mouse/*`、`/screenshot` 為本套件主要用途，預設開啟，但受 token 保護；只需操控 Chrome 時可用 `enableSystem: false`／`--no-system` 整批關閉（`403 SYSTEM_DISABLED`） |
| 操作紀錄 | 預設開啟：每次控制動作與每次被拒絕之請求各記一行（時間、端點、來源 IP、狀態碼、耗時、不含機敏內容之參數摘要）；token、輸入文字、script 全文一律不記，詳見[操作紀錄](#操作紀錄audit-log) |
| log | 不印 token 全文，只印來源與 token 檔路徑；啟動時印出目前啟用之能力。失敗之紀錄預設只有種類、狀態碼與路由，不含例外原文（`logDetail`、`funLog` 才取得到） |
| 失敗之回應 | `error` 一律為固定文字，不帶例外原文（`/chrome/evaluate` 之腳本自己之錯誤除外），見[響應契約](#響應契約) |
| 占用 | 各類操作有同時執行數、等候數與時限，避免單一呼叫端占用整個服務，見[同時執行與等候](#同時執行與等候) |

**為什麼只綁本機仍要 token**：不設認證時，使用者瀏覽的任何網頁都能對 `http://127.0.0.1:7000` 送請求（跨站偽造），DNS rebinding 亦可繞過同源限制；token 是唯一不靠瀏覽器行為的防線，`Host`／`Origin` 檢查則是縱深防禦。

**token 格式與取得**

- 16～256 個可印字元（ASCII `!`～`~`，不含空白）；不合規格拒絕啟動（不回顯 token）。自動產生者為 43 字元之隨機字串（256 bit）。
- 未給時**每次啟動重新產生**（舊 token 作廢），寫入 `tokenFile`（預設 `~/.w-screenctl/token-<port>`；綁定位址不是預設的 `127.0.0.1` 時為 `token-<位址>-<port>`，同 port 不同位址之實例不會共用同一檔）。檔案在 server 成功綁定 port 後才寫，故第二個實例因 port 衝突而失敗時不會覆寫執行中實例之 token。寫入一律先寫同目錄暫存檔再一次到位（失敗時舊檔原封不動）；你以 `tokenFile` 明指、而啟動期間被另一個程序先建立時，會拒絕啟動而不覆寫（請讓每個實例用自己的檔案）。
- `allowedOrigins` 會正規化成瀏覽器送出之 Origin 表示法（小寫、去預設 port：`https://x:443` 即 `https://x`、去前導零、IPv4 簡寫展開），允許一個尾斜線（`https://x/`）；含路徑、多個尾斜線、無效 IPv6、超界 port、非字串元素一律拒絕啟動。請求之 `Origin` 與正規化後之白名單逐字比對。
- 權限：POSIX 目錄 `0700`、檔案 `0600`；Windows 之 mode 位元無作用，權限取決於所在資料夾之 ACL（使用者家目錄預設僅本人與系統管理者可讀）。若改用共用資料夾請自行收緊 ACL。
- 要固定 token（例如 service）：預先建立 token 檔（`openssl rand -base64 32 > ~/.config/screenctl/token && chmod 600 ~/.config/screenctl/token`），以 `SCREENCTL_TOKEN_FILE`／`--token-file` 指向它。檔案須存為 UTF-8／ASCII（PowerShell 5.1 之 `>` 會寫出 UTF-16，請用 `Set-Content -Encoding ascii`）。
- 輪替：改檔案內容（或刪檔）後重啟。

**驗證失敗之回應**（皆為 `{ ok:false, error, code, retry:'never' }`）：

| HTTP | `code` | `error` | 觸發 |
|---|---|---|---|
| 400 | `BAD_REQUEST` | `bad request` | 請求目標不含路徑（含 `OPTIONS *`）、無法解析，或路徑參數無法解碼（在 `Host`、`Origin` 檢查之後判定，不論有無 token） |
| 401 | `UNAUTHORIZED` | `unauthorized` | 缺 `Authorization`、方案不是 Bearer、token 錯（附 `WWW-Authenticate: Bearer`） |
| 403 | `FORBIDDEN_HOST` | `forbidden host` | `Host` 標頭不在白名單、重複、格式不合，或與請求行之主機不同 |
| 403 | `FORBIDDEN_ORIGIN` | `forbidden origin` | 請求帶 `Origin` 且不在 `allowedOrigins` |
| 403 | `EVALUATE_DISABLED` | `forbidden: /chrome/evaluate is disabled; …`（附開啟之方法） | 呼叫 `/chrome/evaluate` 但未開啟（需先通過 token 驗證） |
| 403 | `SYSTEM_DISABLED` | `forbidden: system-level mouse/keyboard/screenshot endpoints are disabled; …`（附開啟之方法） | 呼叫系統級端點（`/screenshot`、`/mouse/*`、`/keyboard/*`）但已以 `enableSystem: false` 關閉（需先通過 token 驗證） |
| 403 | `UNDECLARED`、`FORBIDDEN` | `forbidden` | 只見於自加之路由：沒有以 `server.app.gate.route` 宣告者；宣告了不認得之權限名稱者 |

`driver: 'plugin'` 者另有：一般請求呼叫 `/plugin` 回 426 `UPGRADE_REQUIRED`；來自瀏覽器外掛以外之連線回 403 `FORBIDDEN_ORIGIN`；等候配對之連線已有 5 條者回 503 `BUSY`。外掛端未勾選「允許執行程式碼」者，`/chrome/evaluate` 亦為 403 `EVALUATE_DISABLED`。

**綁非迴路位址（不建議）**：token 以明文走 HTTP，且不限 `Host` 之名稱（除非設 `allowedHosts`；格式不合或重複之 `Host` 一律 `403` 並記錄）。請改用 SSH 通道或 TLS 反向代理，並以防火牆限制來源。能呼叫者等同取得主機之鍵鼠與 Chrome 控制權（含 `file://` 讀取與有頭 Chrome 之任意操作），請視 token 為主機密碼。

### 操作紀錄（audit log）

預設開啟。每次經 HTTP 的**控制動作**（系統級 `/screenshot`、`/mouse/*`、`/keyboard/*`，與 `/chrome/*` 含 open／navigate／evaluate／screenshot／頁面級滑鼠鍵盤／`GET /chrome`／`DELETE /chrome`）與每次**被拒絕的請求**（400／401／403：請求目標不含路徑或無法解析〔`BAD_REQUEST`〕、缺或錯 token、`Origin`／`Host` 被擋、evaluate 未開、系統級已關閉）各記一行 JSON（JSONL）。**不記**：公開的 `GET /health` 成功、未註冊路徑的 404、預檢成功。

```jsonl
{"ts":"2026-10-26T06:30:01.123Z","method":"POST","path":"/mouse/click","ip":"127.0.0.1","status":200,"ms":14,"ok":true,"params":{"x":960,"y":540,"button":1}}
{"ts":"2026-10-26T06:30:02.456Z","method":"POST","path":"/keyboard/type","ip":"127.0.0.1","status":200,"ms":22,"ok":true,"params":{"textLen":12}}
{"ts":"2026-10-26T06:30:03.789Z","method":"POST","path":"/chrome/evaluate","ip":"127.0.0.1","status":200,"ms":9,"ok":true,"params":{"scriptLen":14,"scriptSha256":"…64 hex…"}}
{"ts":"2026-10-26T06:30:05.000Z","method":"POST","path":"/chrome/navigate","ip":"127.0.0.1","status":200,"ms":310,"ok":true,"params":{"url":"https://example.com/path"}}
{"ts":"2026-10-26T06:30:09.000Z","method":"GET","path":"/chrome","ip":"192.168.1.8","status":401,"ms":1,"ok":false,"code":"UNAUTHORIZED","denied":"UNAUTHORIZED"}
{"ts":"2026-10-26T06:30:11.000Z","method":"POST","path":"/chrome/open","ip":"127.0.0.1","status":403,"ms":1,"ok":false,"code":"FORBIDDEN_ORIGIN","denied":"FORBIDDEN_ORIGIN","origin":"https://evil.example"}
```

| 欄位 | 說明 |
|---|---|
| `ts` | 請求到達時間（ISO 8601，UTC） |
| `method`／`path` | HTTP 方法與路徑（不含查詢字串與片段；超長截斷 200 字元；未註冊之路徑，過長之片段以 `<long>` 取代，含 `@` 之片段以 `<masked>` 取代）。請求目標不含路徑者為空字串，`OPTIONS *` 為 `*`，其他不以 `/` 開頭者（如無法解析之網址）一律為 `<invalid>`，不記原文 |
| `ip` | 連線的來源位址（請求一開始即取下之 socket 位址，客戶端中途斷線仍有；**不採信** `X-Forwarded-For` 等可偽造標頭；IPv4-mapped 位址正規化為 IPv4） |
| `status` | HTTP 狀態碼（見[響應契約](#響應契約)）。**499 為沒有送出回覆**：請求端中途離開、以 chunked 送出之本體過大（以上 `code` 為 `ABORTED`，或為操作自己之結果），或本體未在時限內送完而由伺服器中斷連線（`code` 為 `BODY_TIMEOUT`） |
| `ms` | 自請求到達至處理結束之耗時（毫秒），**含等候名額之時間** |
| `ok`／`code` | 操作是否成功與穩定代碼（同回應之 `code`）。執行中請求端離開者，動作照常做完，兩欄為操作自己之結果；等候中離開者不執行，為 `ok: false`、`ABORTED`。要篩選失敗者用 `ok`，不用 `status`。不記錯誤訊息全文 |
| `denied` | 僅被拒絕於操作之前者出現：`UNAUTHORIZED`、`FORBIDDEN_HOST`、`FORBIDDEN_ORIGIN`、`EVALUATE_DISABLED`、`SYSTEM_DISABLED`、`UNDECLARED`、`FORBIDDEN`、`BAD_REQUEST`（只限對到路由之前即被拒者：請求目標不含路徑、無法解析，或路徑參數無法解碼；本體格式不合、payload 驗證失敗者只有 `code`，沒有本欄） |
| `origin`／`host` | 僅 `FORBIDDEN_ORIGIN`／`FORBIDDEN_HOST` 時附上，便於追查（請求行之主機與 `Host` 不同者亦為 `FORBIDDEN_HOST`，此時 `host` 為標頭之值）：只記通過語法檢查之值（`origin` 只留 `scheme://host[:port]`，去除帳密、路徑、查詢字串；`host` 為 `host[:port]`），其餘記 `<invalid>` |
| `params` | 參數摘要（下表）；被拒絕、或驗證失敗（400）的請求不附 |

`driver: 'plugin'` 者另記外掛連線之事件。這些不是 HTTP 請求，只有下列五欄，不含網址與標題：

```jsonl
{"ts":"2026-10-26T06:31:00.000Z","event":"plugin.pair","ip":"127.0.0.1","ok":true}
{"ts":"2026-10-26T06:31:04.000Z","event":"plugin.grant","ip":"127.0.0.1","ok":true}
{"ts":"2026-10-26T06:40:12.000Z","event":"plugin.end","ip":"127.0.0.1","ok":true,"code":"STOPPED"}
```

| `event` | 記於 | `code` |
|---|---|---|
| `plugin.upgrade` | 連線被拒（`Host` 不合者記為一般之 `GET /plugin`） | `FORBIDDEN_ORIGIN`、`BUSY` |
| `plugin.pair` | 配對成功或失敗 | 失敗者：`PAIRING`（配對碼不符）、`PROTOCOL`（版本不符）、`TIMEOUT`（5 秒內未完成）、`TOO_LARGE`（逾 8 KiB）、`BAD_MESSAGE`、`LEFT`（中途離開） |
| `plugin.grant` | 使用者按下允許 | 無 |
| `plugin.end` | 控制結束 | `STOPPED`、`CANCELLED`、`CLOSED`、`CRASHED`、`UNSUPPORTED`、`REPLACED`、`RELEASED`（`DELETE /chrome`）、`LOST`（中斷已久）、`STOPPING` |

**參數摘要只含不敏感的欄位**（由白名單複製，不展開 payload）：

| 端點 | `params` |
|---|---|
| `/mouse/click`、`/chrome/mouse/click` | `x`、`y`、`button` |
| `/mouse/dblclick`、`/chrome/mouse/dblclick` | `x`、`y` |
| `/mouse/drag`、`/chrome/mouse/drag` | `fromX`、`fromY`、`toX`、`toY`、`button` |
| `/mouse/scroll`、`/chrome/mouse/scroll` | `x`、`y`、`direction`、`amount` |
| `/keyboard/key`、`/chrome/keyboard/key` | `keys`：已知的具名鍵與快捷鍵（`Enter`、`F5`、`ctrl+a`）原樣記；**單一可印字元**（以字素計，單一 emoji 也算一個；Playwright 的 `KeyA`／`Digit5` 亦同；可能是逐鍵輸入的密碼）只記 `<char>`（`shift+7` → `shift+<char>`）；**不是已知鍵名**的其他字串只記 `<key>` |
| `/keyboard/type`、`/chrome/keyboard/type` | **只記 `textLen`（字元數）**，絕不記文字 |
| `/chrome/evaluate` | **只記 `scriptLen` 與 `scriptSha256`**（UTF-8 的 SHA-256），不記 script |
| `/chrome/open` | `url`（去除查詢字串、片段、帳密）、`mode`、`window`、`viewport`、`userData`（只記 `true`＝有指定自訂 profile，不記路徑）、`opt`（`headless`、`disableGpu`、`disableSandbox`、`deviceScaleFactor`） |
| `/chrome/navigate` | `url`（同上） |
| `/screenshot` | `region`（若有） |
| 其餘（`GET /chrome`、`DELETE /chrome`、`/chrome/screenshot`） | 無 |

**一律不記**：token 與 `Authorization` 標頭、請求本體、輸入文字、script 全文、網址的查詢字串／片段／帳密（任何協定，含 `about://user:pw@…`）、`userData` 路徑、回應內容（例如截圖）。新增路由而未登錄摘要時，預設不記任何參數。

**額外的防線**：寫檔前會自整行清除「目前的 token 全文」與外掛之配對碼（含 JSON 跳脫形式，記為 `<redacted>`），不論它經由哪個載體進到紀錄項（例如被誤放進路徑）。已註冊路由記路由樣板；**未註冊路徑**的路徑文字是呼叫端可控字串，超過 24 字元的片段記為 `<long>`，含 `@` 的片段（可能是帳密）記為 `<masked>`，整體截斷 200 字元。

**位置、權限、大小**

- 預設 `~/.w-screenctl/audit-<port>.jsonl`（與 token 檔同目錄；綁定位址不是預設的 `127.0.0.1` 時為 `audit-<位址>-<port>.jsonl`）；以 `auditLogFile`／`SCREENCTL_AUDIT_LOG_FILE`／`--audit-log-file` 改位置。檔案於首次寫入時才建立；POSIX 檔案 `0600`、新建目錄 `0700`；Windows 依資料夾 ACL（使用者家目錄預設僅本人與系統管理者可讀）。
- 單檔上限預設 5 MiB（`auditLogMaxBytes`），超過即輪替：`audit-7000.jsonl` → `audit-7000.jsonl.1` → … → `audit-7000.jsonl.5`，最舊者刪除；預設保留 5 份（`auditLogKeep`，0 表示不留舊檔）。總量上限約 `(keep + 1) × maxBytes`（預設約 30 MiB）。一行不會被拆到兩個檔；單筆即超過上限者仍完整寫入。每次寫入前都重新取得實際檔案大小（重啟、外部截斷、部分寫入失敗都不會讓上限失準）。輪替要嘛全部完成，要嘛各檔之內容與名稱全部回到輪替之前（例如某一份備份被其他程式占用時），下一筆寫入再試（其間另有程式建立或刪除其中之檔者，該檔不覆寫，原內容留在暫時名稱下，至下次輪替時清除）；最舊一份於其餘各檔都改名成功之後才刪除，反覆失敗不會減少備份。輪替期間另有 `.rotating`、`.dropping` 兩個暫時名稱，完成後即不存在。調降 `auditLogKeep` 後，超出的舊輪替檔於首次寫入後刪除；刪不掉者（例如被其他程式占用）不影響紀錄之寫入，console 警告 `[audit] cannot remove old audit logs …`（同一原因只警告一次），下次輪替後之第一筆成功寫入時再試；調降 `auditLogMaxBytes` 後，既有較大的舊檔不會被截斷（避免毀損稽核資料），隨輪替自然汰換。POSIX 下既有的紀錄檔與各輪替檔若權限寬於 `0600`，首次寫入後會收緊為 `0600`（既有目錄的權限不改）。
- 同步寫入（一筆一行，並行請求不會交錯）。**一個紀錄檔請只給一個實例寫入**（預設檔名含 port 即為此）。

**寫檔失敗不影響請求**：紀錄檔無法寫入（磁碟滿、路徑不可寫、輪替被拒…）時，控制動作與回應照常，console 只警告一次（`[audit] cannot write audit log …`），寫入恢復成功後才會再次警告；輪替失敗時為維持檔案大小有界，會丟棄新紀錄。寫入只成功一半（例如磁碟剛好滿）而留下殘行時，下一筆前會先換行，殘行不會黏到下一筆（下一筆仍可獨立解析）。

**關閉**：`auditLog: false`／`SCREENCTL_AUDIT_LOG=0`／`--no-audit-log`；關閉時啟動輸出會印警告。只想限縮能力而非關紀錄，用 `enableSystem: false`／`--no-system`。

**隱私與使用提醒**：紀錄檔含端點、來源 IP、座標、不含查詢字串的網址等操作軌跡，屬使用者本機資料；請勿納入版控或對外分享。它是營運稽核用的紀錄，**不是防竄改紀錄**（能寫該目錄者可改檔）。查看：`tail -f ~/.w-screenctl/audit-7000.jsonl`；PowerShell：`Get-Content "$HOME\.w-screenctl\audit-7000.jsonl" -Wait -Tail 20`；只看被拒絕的：`grep '"denied"' ~/.w-screenctl/audit-7000.jsonl`。

### 以外掛操作使用者自己之瀏覽器

預設由本服務自己啟動一個 Chrome（`driver: 'playwright'`）。改用 `driver: 'plugin'` 者不啟動瀏覽器：使用者在自己之 Chrome 或 Edge 安裝本套件之外掛，於要交出之分頁按下允許後，同一批 `/chrome/*` 指令即在該分頁執行。指令、輸入格式、回覆格式與錯誤代碼不變。

#### 專案端

1. 以外掛驅動啟動服務，啟動輸出會列出配對碼檔之位置（不印內容）：

   ```bash
   node g.mjs --driver plugin
   # [security] plugin token file: /home/you/.w-screenctl/plugin-token-7000 (enter its contents in the extension as the pairing code; it is not printed)
   ```

   程式內呼叫者：`await WScreenctl({ port: 7000, token, driver: 'plugin' })`。配對碼檔已存在者沿用，服務重新啟動後使用者不必重新配對。

2. 匯出外掛資料夾，交給使用者：

   ```bash
   node g.mjs --export-plugin ./screenctl-plugin --browser chrome --server http://127.0.0.1:7000
   ```

   要一併填好配對碼者由程式匯出：

   ```js
   import exportPlugin from 'w-screenctl/src/exportPlugin.mjs'

   let r = await exportPlugin('./screenctl-plugin', { browser: 'chrome', server: 'http://127.0.0.1:7000', token: pairingCode })
   // => { success: '<資料夾絕對路徑>' } 或 { error: '<原因>' }，不拋錯
   ```

   | 輸入 | 說明 |
   |---|---|
   | `browser` | 必給：`'chrome'` 或 `'edge'`，兩者內容相同 |
   | `server`、`token` | 可不給；給了則寫入該資料夾之 `config.json`，使用者開啟外掛時已填好。`server` 只收 `http`、`https` 之位址，不含路徑；`token` 為配對碼（不是 API 之 token），寫入後該資料夾須與配對碼同樣保管 |
   | 資料夾 | 不存在即建立；為先前匯出者即更新；另有其他檔案者拒絕，一個檔案都不寫 |

3. 等使用者允許後照常下指令。沒有受控分頁時，`POST /chrome/open` 回 503 `CHROME_NOT_OPEN`、`retry: "never"`，請使用者按下允許再試；目前狀態由 [`GET /chrome`](#22-查詢-chrome-狀態) 查詢。

#### 使用者端

1. **載入外掛**：

   | 瀏覽器 | 步驟 |
   |---|---|
   | Chrome（121 以上） | 開啟 `chrome://extensions` → 打開右上角之「開發人員模式」→ 按「載入未封裝項目」（Load unpacked）→ 選擇收到之資料夾 |
   | Edge（121 以上） | 開啟 `edge://extensions` → 打開「開發人員模式」（Developer mode）→ 按 Load unpacked（中文介面之名稱依版本而異）→ 選擇收到之資料夾 |

   載入後資料夾須留在原處，瀏覽器每次啟動都從該處讀取。更新時以新匯出者覆蓋同一個資料夾，再於同一頁按該外掛之重新載入。

2. **配對**：點工具列之外掛圖示，填伺服器位址（預設 `http://127.0.0.1:7000`）與配對碼（配對碼檔之內容）。存下後以遮蔽顯示，不必每次填；已由專案端填好者略過。

3. **允許**：切到要交出之分頁，按「允許控制此分頁」。受控期間外掛圖示有標記，瀏覽器上方顯示除錯提示列。要收回時按「停止」，或按提示列之「取消」。

專案端要用 `/chrome/evaluate` 者，使用者另須勾選「允許執行程式碼」（預設不勾）。

#### 與預設驅動之差異

| 項目 | `playwright`（預設） | `plugin` |
|---|---|---|
| 操作之對象 | 本服務啟動之 Chrome，登入狀態存於 `fdUserData` | 使用者允許之一個分頁，使用其目前之登入狀態 |
| `POST /chrome/open` | 沒有開啟即啟動 | 不啟動：有受控分頁者沿用並導頁（`reused: true`），沒有者 503 `CHROME_NOT_OPEN`、`retry: "never"`；連線中斷期間為 `retry: "after_1s"` |
| `mode: "replace"` | 關掉重開 | 於同一視窗之背景另開一個分頁接手（`reused: false`），不切換使用者正在看之分頁，原分頁不關閉；開不成者原分頁維持受控 |
| `window`、`viewport`、`userData`、`opt.*`、`fdUserData` | 啟動時採用 | 一律不讀；前四項之格式照樣檢查 |
| `DELETE /chrome` | 關閉 Chrome | 結束控制，不關使用者之分頁；只關由 `mode: "replace"` 開出者。之後須由使用者重新允許 |
| `GET /chrome` | `driver: "playwright"` | `driver: "plugin"`，另有 `plugin`（見 [2.2](#22-查詢-chrome-狀態)） |
| 可開啟之網址 | 依 Chrome | `http:`、`https:`、`about:blank`；`file:` 須由使用者在該外掛之詳細資料頁打開檔案網址之存取。其餘不導頁，控制維持不變 |
| `/chrome/evaluate` | 服務端開啟即可 | 服務端與外掛兩邊都要開；外掛未開者 403 `EVALUATE_DISABLED` |
| `/chrome/screenshot` | 像素數依 `deviceScaleFactor` | 寬高等於頁面之 `innerWidth`、`innerHeight`，不受螢幕縮放與頁面縮放影響：圖上之一個像素即座標之一個單位 |
| 不認得之鍵名 | 400 `VALIDATION`；`Control+<不認得>` 之前半可能已送出 | 400 `VALIDATION`，一個事件都不送出 |

受控分頁在背景，或另一個視窗在前面時，以上操作照常執行，使用者可以繼續看其他分頁。

控制於下列情形結束，`GET /chrome` 轉為 `closed`，`lastError` 說明原因，執行中之操作立即得 503 `CHROME_NOT_OPEN`：使用者按「停止」或「取消」、關閉該分頁、允許另一個分頁或另一個瀏覽器（以最新一次為準）、分頁當掉、經連結或轉址進入不能控制之頁面（如瀏覽器設定頁、擴充功能商店）。

連線中斷時外掛每 5 秒重連一次。60 秒內恢復者接續控制，`createdAt` 不變；中斷當時執行中之操作已失敗，不會自動重送。逾 60 秒，或服務已重新啟動者，須由使用者重新允許。

#### 網頁之提示框

受控期間，網頁之 `alert`、`confirm`、`prompt` 自動取消。離開頁面之確認框依引起者處理：

| 情形 | 處理 |
|---|---|
| 由指令引起（如導頁） | 自動接受 |
| 由指令引起，而該頁面為使用者按下允許時已開著、且有未儲存之內容 | 取消，不離開；該指令回 500 `UNKNOWN`，`error` 說明頁面有未儲存之內容 |
| 由使用者自己之操作引起 | 留給使用者；其開啟期間之指令立即回 500 `UNKNOWN`，不等到逾時 |

#### 安全

- 外掛只控制使用者按下允許之分頁，與由 `mode: "replace"` 開出者。但允許之後，能呼叫本服務者可在該分頁開啟任何網站，並以使用者目前之登入身分操作，直到使用者按停止。只交給信任之服務。
- **配對碼不在連線上傳送**：外掛與服務各以配對碼證明自己，任一方不符即關閉。外掛確認對方為已配對之服務之前，不送出任何分頁資訊，也不執行指令；其他程式占用同一個埠時得不到內容。自行指定配對碼者請用隨機字串，且不可與 `token` 相同。
- 授權只存在瀏覽器執行期間，瀏覽器關閉即失效。位址、配對碼與勾選存於該瀏覽器之設定檔。
- 外掛自行檢查每一則指令，不符者不執行；只回傳指令之結果、受控分頁目前之網址，以及控制之開始與結束。
- 外掛要求之權限為 `debugger`（操作分頁）與 `storage`（存上述設定）；不要求讀取全部網站之權限。
- 服務在另一台電腦而以 `http` 連線時，內容未加密且可能遭竄改，外掛會顯示提醒。請用 SSH 通道或 TLS 反向代理。
- 連線端點為同一埠之 `/plugin`（WebSocket），只接受來自瀏覽器外掛之連線，與 `allowedOrigins` 無關；`Host` 之檢查與其他端點相同。以一般請求呼叫者回 426 `UPGRADE_REQUIRED`。

#### 限制

- 一次只控制一個分頁。
- 受控期間之除錯提示列由瀏覽器顯示，無法隱藏。
- 公司管理之瀏覽器可能以政策禁止載入未封裝之外掛或使用除錯功能，此時不能使用。
- 無痕視窗須由使用者在該外掛之詳細資料頁允許。
- 內嵌框架之操作、拖曳與組合鍵已於 Linux 之 Chromium 驗證；macOS 之編輯快捷鍵（如 `Meta+A`）依瀏覽器所在平台處理，沒有實測。
- 服務端適用 Node.js 24.9 以上。較舊者仍可使用，差別為其他路徑之請求帶 `Upgrade` 標頭時回 404，而不是照一般請求處理。
- `/mouse/*`、`/keyboard/*`、`/screenshot` 操作的是服務所在電腦之桌面，與本驅動無關；不需要者以 `enableSystem: false` 關閉。

### 通用約定

- Base URL：`http://127.0.0.1:{port}`，預設 `http://127.0.0.1:7000`（請用 `127.0.0.1`；部分用戶端會先解析 `localhost` 為 `::1` 而連不上）
- 除 `GET /health` 外，所有請求須帶 `Authorization: Bearer <token>`（以下範例以 `$AUTH` 代表此標頭）
- 所有 POST 用 `Content-Type: application/json`
- 回應一律 JSON
- 截圖一律 base64 PNG
- 座標皆以左上角為原點
- CORS 預設關閉（見[安全預設](#安全預設)）
- payload 上限 10 MB

```bash
HOST=http://127.0.0.1:7000
AUTH="Authorization: Bearer $(cat ~/.w-screenctl/token-7000)"
```

### 響應契約

**成功**：
```json
{ "ok": true, ...payload }
```

**失敗**（一律帶對應之 HTTP 狀態碼）：
```json
{ "ok": false, "error": "<message>", "code": "<stable_code>", "retry": "<hint>" }
```

唯一例外：`/chrome/open` 已開啟 Chrome 而導頁失敗者仍為 200，由 `gotoOk`、`gotoError` 告知。

`retry` 對照：
| `retry` | 意義 |
|---|---|
| `never` | 環境問題或永久性錯誤，重試也沒用 |
| `after_1s` | 逾時、名額已滿、等候逾時、停止中：1 秒後可重試。逾時之輸入可能已部分生效，重送前先確認 |
| `after_recovery` | chrome 處於 `closed` 狀態（含異常死亡），需先 `POST /chrome/open` 恢復 |

`code` 是穩定的程式判斷 key（caller 寫分支用，比 message 字串穩）：
| `code` | HTTP | `retry` | 觸發情境 |
|---|---|---|---|
| `VALIDATION` | 400 | `never` | Joi schema 拒絕 payload，或不認得之鍵名 |
| `BAD_REQUEST` | 400 | `never` | 本體不是合法之 JSON、壓縮本體損壞、請求目標不含路徑或無法解析、路徑參數無法解碼，或 Cookie 標頭格式不合（不論有無 token） |
| `UNAUTHORIZED` | 401 | `never` | 缺 / 錯 Bearer token |
| `FORBIDDEN_HOST` | 403 | `never` | `Host` 標頭不在白名單、重複、格式不合，或與請求行之主機不同；疑似 DNS rebinding |
| `FORBIDDEN_ORIGIN` | 403 | `never` | 請求帶 `Origin` 且不在 `allowedOrigins`，即跨站請求 |
| `EVALUATE_DISABLED` | 403 | `never` | `/chrome/evaluate` 未開啟，或使用者沒有在外掛勾選「允許執行程式碼」 |
| `SYSTEM_DISABLED` | 403 | `never` | 系統級端點已關閉 |
| `UNDECLARED`、`FORBIDDEN` | 403 | `never` | 自加之路由沒有宣告；宣告了不認得之權限名稱 |
| `NOT_FOUND` | 404 | `never` | 沒有此路徑，或方法不合 |
| `BODY_TIMEOUT` | 408 | `never` | 本體沒有在時限內送完；只有其餘部分隨後到齊者才收得到此回應，否則為連線中斷 |
| `BODY_TOO_LARGE` | 413 | `never` | 本體超過 10 MB；以 chunked 送出者為連線中斷 |
| `BAD_MEDIA_TYPE` | 415 | `never` | 不支援之 `Content-Type` |
| `UPGRADE_REQUIRED` | 426 | `never` | 以一般請求呼叫外掛之連線端點 `/plugin`（只在 `driver: 'plugin'`） |
| `UNKNOWN` | 500 | `never` | 其餘操作失敗；`/chrome/evaluate` 之腳本自己之錯誤 |
| `BAD_RESPONSE` | 500 | `never` | 結果無法轉為 JSON（如腳本回傳 BigInt） |
| `CLOSE_FAILED` | 500 | `never` | `DELETE /chrome` 關閉失敗，或逾 35 秒仍未關完；Chrome 可能仍在執行 |
| `HANDLER_ERROR` | 500 | `never` | 不經名額之路由（`GET /chrome`、`GET /health`、自加之路由）之處理函數拋出錯誤 |
| `CHROME_NOT_OPEN` | 503 | `after_recovery` | chrome 不是 open（含 caller 操作期間 chromium 死亡，或外掛之控制結束） |
| `CHROME_NOT_OPEN`（`driver: 'plugin'` 之 `POST /chrome/open`） | 503 | `never`；連線中斷期間 `after_1s` | 沒有受控分頁，須由使用者在外掛按下允許；外掛之連線中斷，等它重連 |
| `BUSY` | 503 | `after_1s` | 等候者已滿，未執行 |
| `QUEUE_TIMEOUT` | 503 | `after_1s` | 等候逾時，未執行 |
| `STOPPING` | 503 | `after_1s` | 服務停止中，未執行 |
| `TIMEOUT` | 504 | `after_1s` | 操作逾時。依錯誤之種類判定，網址、鍵名、輸入文字或頁面文字含 timeout 字樣者不算 |

`ABORTED` 只見於[操作紀錄](#操作紀錄audit-log)：請求端已離開，沒有回覆。

**`error` 之固定文字**（操作失敗者；不帶例外原文，原文只進伺服端紀錄，見 `logDetail`、`funLog`）：

| `code` | `error` |
|---|---|
| `CHROME_NOT_OPEN` | `chrome is not open`；外掛驅動之 `/chrome/open`：`no browser tab is allowed: the user must open the w-screenctl extension in the browser and press "Allow control of this tab"`、`the browser extension is disconnected` |
| `TIMEOUT` | 本套件之時限：`<名稱> timeout[<N>ms]`（如 `evaluate timeout[5000ms]`、`chrome/mouse/drag timeout[10000ms]`、`launchPersistentContext timeout[20000ms]`）；`browser launch timed out`；Linux 後端 `xdotool timeout`、`import timeout`；其餘 `the operation timed out` |
| `VALIDATION` | 鍵名不認得：`"keys" has an unknown key name`；其餘為 Joi 之訊息（只含欄位名與規則） |
| `UNKNOWN` | 導頁：`navigation failed: net::ERR_…`；啟動 Chrome：`browser launch failed`、`browser launch hook failed`、`unsupported environment: PWDEBUG`、`unsupported environment: SELENIUM_REMOTE_URL`、`logon guard: …, launch refused`、`playwright-core version does not match w-playwright`、`cannot create user data folder`；Linux 後端：`xdotool failed`、`xdotool unavailable`、`import failed`、`import unavailable`；其餘 `the operation failed` |
| `UNKNOWN`（外掛驅動） | 導頁失敗同上；`the browser extension does not open this kind of address`、`the page has unsaved changes made before control was allowed; it was not left`、`a dialog opened by the user is waiting for an answer in the controlled tab`、`this position is inside an embedded frame that cannot be operated`、`the result is too large`（逾 48 MiB）、`the operation failed` |
| `EVALUATE_DISABLED`（外掛未勾選） | `forbidden: the user must tick "Allow running code" in the browser extension` |
| `UNKNOWN`（`/chrome/evaluate`） | 腳本自己之錯誤為其原文 |
| `CLOSE_FAILED` | `failed to close chrome` |
| `BUSY`／`QUEUE_TIMEOUT`／`STOPPING` | `too many operations are waiting`／`the operation did not start in time`／`the server is stopping` |

**Joi 驗證錯誤**（payload 型別 / 欄位 / 範圍錯）→ HTTP 400 + 統一格式：
```json
{ "ok": false, "error": "\"x\" must be a number", "code": "VALIDATION", "retry": "never" }
```

caller 可寫一個 generic retry helper：看 HTTP status、ok、code、retry，四層判斷下一步動作。HTTP 用戶端預設對非 2xx 中止者（如 `curl -f`、axios），須改為先讀本文。

### 同時執行與等候

操作分五類，各有自己之名額、互不影響；同類之內先到先執行，避免單一呼叫端占用整個服務：

| 類別 | 端點 | 同時執行數 |
|---|---|---|
| Chrome 開關 | `POST /chrome/open`、`DELETE /chrome` | 1 |
| 頁面輸入 | `/chrome/mouse/*`、`/chrome/keyboard/*` | 1：同一頁只有一組滑鼠與鍵盤，拖曳等多步操作不會被另一個操作插入 |
| 頁面其他 | `/chrome/screenshot`、`/chrome/navigate`、`/chrome/evaluate` | `maxConcurrent`，預設 10 |
| 系統級輸入 | `/mouse/*`、`/keyboard/*` | 1：整台機器只有一組滑鼠與鍵盤 |
| 系統截圖 | `/screenshot` | 1 |

- 沒有名額者等候：每類至多 `maxQueue`（預設 50）個，已滿即回 503 `BUSY`；等候至多 `queueTimeoutMs`（預設 60000 毫秒），逾時回 503 `QUEUE_TIMEOUT`。兩者皆未執行，可放心重送。
- 等候中請求端中斷連線者不再執行。執行中中斷者照常做完，結果記於[操作紀錄](#操作紀錄audit-log)。
- 服務停止時，等候者立即得 503 `STOPPING`。其後送來之操作：以停止訊號或 `gracefulShutdown()` 停止者，關閉 Chrome 期間得 503 `STOPPING`；伺服器停止接收連線之後（含直接呼叫 `server.stop()` 者）為連線被拒。以上均未執行。執行中者：以停止訊號或 `gracefulShutdown()` 停止者，關閉 Chrome 後至多再等 10 秒，逾時者連線中斷；直接呼叫 `server.stop()` 者依其 `timeout`。
- 停止訊號（`SIGTERM`、`SIGINT`）只在伺服器執行期間監聽，收到後依序停止並結束行程。直接呼叫 `server.stop()` 者停止後即不再監聽，也不關閉 Chrome；要一併關閉者用 `gracefulShutdown()`（完成後結束行程）。
- 同一行程有多個實例時，停止訊號與 `gracefulShutdown()` 都會停止全部執行中之實例（含停止期間才啟動完成者），全部完成（或各自逾 60 秒）後才結束行程。
- 停止時若先前之 Chrome 尚未確定關完（見 [2.3 關閉 Chrome](#23-關閉-chrome)），再等同一次關閉至多 35 秒，且不超過停止開始後 45 秒；仍未關完者照常結束。
- `GET /health`、`GET /chrome` 不需名額。名額屬於各個伺服器實例；同一台機器起多個實例時，系統級輸入仍可能互相插入。

**時限**（自開始執行起算，不含等候；固定值）：

| 端點 | 時限 |
|---|---|
| `POST /chrome/open`、`DELETE /chrome` | 120 秒 |
| `/chrome/navigate` | 20 秒（導頁本身 15 秒，先到期） |
| `/chrome/evaluate` | 10 秒（腳本 5 秒，先到期） |
| `/chrome/screenshot`、`/chrome/mouse/*`、`/chrome/keyboard/key` | 10 秒 |
| `/chrome/keyboard/type` | 10 秒，每字另加 30 毫秒，至多 300 秒 |
| `/screenshot`、`/mouse/*`、`/keyboard/key` | 30 秒 |
| `/keyboard/type` | 30 秒，每字另加 100 毫秒，至多 300 秒 |

- 到期回 504 `TIMEOUT` 並讓出名額。到期只是不再等待，**已送出之動作無法收回，可能已部分或全部生效**：重送前先截圖確認；超長文字請分次送出。
- 頁面拖曳與組合鍵失敗或到期時，會先補做放開再回覆，避免留下按住之狀態：拖曳放開滑鼠鍵，組合鍵依所送之 `keys` 逐鍵放開。補做至多 2 秒，故回覆至多再晚 2 秒。系統級之拖曳與組合鍵由外部程式一次做完，逾時後**不補做放開**，按鍵可能仍按住：重送前先確認桌面狀態。

### 零信任設計

caller 可任意 retry / 中斷 / agent swap，server 維持自洽：
- **狀態只有兩態**：`open` / `closed`，由 Playwright `context.isClosed()` 即時衍生，不維護自製 state machine。caller 看到的就是當下事實
- `GET /chrome` 永遠回真實當前 state；`closed` 含 `lastError`（chromium 異常死亡時記下原因；主動關閉期間不算異常，下一次成功開啟才清除）
- `POST /chrome/open` 不指定 `mode` 時是 **idempotent**：已開回 `reused: true`；caller 給不同 `url` 自動 navigate 一次；`closed` 則直接 launch
- 所有 lifecycle 操作（open / close / shutdown）走 serial queue 序列化，並發 `/chrome/open` + `DELETE /chrome` 不會 race；timeout 路徑會等底層資源真釋放（最多 30s grace）才放鎖，避免下一筆 retry 撞 `SingletonLock`；關閉後仍未釋放者回 `CLOSE_FAILED`，不當成已關閉
- 失敗響應的 `code` / `retry` 欄位讓 caller 寫穩定分支（不依賴 message 字串）；`error` 為固定文字，不帶例外原文
- 每個操作都有時限與名額，任何請求都會有結果：收到回覆，或連線中斷（本體未送完，或以 chunked 送出而過大者）。請求端自行中斷者，等候中之操作不再執行，執行中者照常做完並記錄
- shutdown 走「先 close chrome → 再 stop server」順序，避免新 chromium 變孤兒；每個實例 60s 硬上限，有任一逾時者以 `process.exit(1)` 結束，由 OS 回收

### 跨平台

| 路由群組 | Linux | Windows |
|---|---|---|
| `/screenshot`, `/mouse/*`, `/keyboard/*`（系統級） | xdotool + ImageMagick | w-mousekey + AHK |
| `/chrome/*`（含頁面級 mouse/keyboard） | Playwright；`driver: 'plugin'` 者為使用者之瀏覽器外掛 | 同左 |
| `/health` 記憶體 | `free -b` + `ps aux` | `os.totalmem/freemem` + `tasklist` |

### 兩層控制：系統級 vs 瀏覽器頁面級

同時暴露兩套滑鼠 / 鍵盤路由，**不衝突**：

| 路徑 | 影響範圍 | 座標系統 | 鍵盤語法 |
|---|---|---|---|
| `/mouse/*`、`/keyboard/*` | **整個桌面**（會打斷其他程式） | 螢幕像素 | xdotool 風格（`Return`、`ctrl+v`） |
| `/chrome/mouse/*`、`/chrome/keyboard/*` | **僅當前 Chrome 頁面** | viewport CSS 像素 | Playwright 風格（`Enter`、`Control+V`） |

選擇原則：
- 操作 Chrome 內元素 → 用 `/chrome/*`，免擔心視窗位置 / 遮擋
- 操作其他 app（vscode、terminal、檔案總管）→ 用系統級

---

### 1. 健康檢查

| 方法 | 路徑 |
|---|---|
| `GET` | `/health` |

> **唯一免 token 之端點**（`GET`，`HEAD` 隨之；仍受 `Host`／`Origin` 檢查）。

```bash
curl $HOST/health
```

回應：
```json
{
  "status": "ok",
  "platform": "win32",
  "chrome": "open",
  "uptime": 123.45,
  "memory": {
    "total": "15.8GB",
    "used": "10.4GB",
    "available": "5.4GB",
    "chromeRSS": "1.3GB"
  }
}
```

| 欄位 | 說明 |
|---|---|
| `platform` | Node.js `process.platform`（`win32` / `linux` / `darwin`...） |
| `chrome` | Chrome 狀態：`open` / `closed` |
| `memory.chromeRSS` | 所有 `chrome.exe` / `chrome` 程序的常駐記憶體加總 |

> `memory` 欄位有 30 秒 cache（以 wsemi `cache().getProxy` 實作：自第一次取得起算 30 秒；同一時刻多個請求共用同一次查詢；查詢失敗不進 cache，下一次請求重查），連續打 /health 不會打爆 ps/tasklist；取不到記憶體資訊時 `memory` 為 `null`，不影響 `/health` 之其餘欄位。

---

### 2. Chrome 管理

> 全域單一 Chrome 實例，所有 caller 共享。共用同一份 user data（cookie / 登入狀態保留）。

#### 2.1 開啟 Chrome

| 方法 | 路徑 |
|---|---|
| `POST` | `/chrome/open` |

Body：
```json
{
  "url": "https://example.com",
  "mode": "reuse",
  "window": { "x": 0, "y": 0, "width": 1280, "height": 800 },
  "viewport": { "width": 1280, "height": 800 },
  "userData": "/custom/path/to/profile",
  "opt": { "headless": true, "disableGpu": false, "disableSandbox": false, "deviceScaleFactor": 1 }
}
```

| 欄位 | 必填 | 說明 |
|---|---|---|
| `url` | 否 | 導頁目標；未給則 `about:blank` |
| `mode` | 否 | 無＝已開時回 `reused: true`（idempotent）；`"replace"`＝關掉重開；`"reuse"`＝同 idempotent，明示意圖 |
| `window` | 否 | OS 視窗外框：`{x, y, width, height}`，位置與大小可分開給（x/y 成對、width/height 成對）；**位置與大小都未給**才套 `--start-maximized`。見下方[四個正交旋鈕](#四個正交旋鈕window--viewport--devicescalefactor-各自可選) |
| `viewport` | 否 | 頁面邏輯尺寸 `{width, height}`（CSS 像素）；未給＝WYSIWYG，跟著實際視窗內容區。兩欄位給就都要給 |
| `userData` | 否 | 完整 user data 路徑（覆寫 server 預設）；未給則用 server 的 `fdUserData`。相對路徑以啟動服務當時之工作目錄為準。非字串、空字串、純空白或含 NUL 字元回 400 `VALIDATION`；資料夾無法建立時回 `error: "cannot create user data folder"` |
| `opt.headless` | 否 | 預設 `true`（無實體視窗）；要用系統級滑鼠鍵盤 / 系統截圖操作這個 chrome，或要肉眼看畫面時給 `false` |
| `opt.disableGpu` | 否 | 預設 `false`（使用顯卡加速）；`true` 加 `--disable-gpu` |
| `opt.disableSandbox` | 否 | 預設 `false`（保留砂盒，較安全）；`true` 加 `--no-sandbox` |
| `opt.deviceScaleFactor` | 否 | 像素密度 DPR（正數），加 `--force-device-scale-factor`；未給則跟隨系統螢幕 DPR |

##### 四個正交旋鈕（window / viewport / deviceScaleFactor 各自可選）

Chrome 的「視窗外框」「頁面邏輯尺寸」「像素密度」是三件**獨立**的事，本 API 拆成可各自指定的旋鈕，互不綁定：

| 旋鈕 | 控制什麼 | 對應 chrome / playwright | 不給時 |
|---|---|---|---|
| `window.x` / `window.y` | OS 視窗左上角位置 | `--window-position` | 不指定位置 |
| `window.width` / `window.height` | OS 視窗外框大小（含標題列 / 邊框） | `--window-size` | 不指定大小 |
| `viewport` | 頁面邏輯尺寸（CSS 像素，`getBoundingClientRect` 的座標系） | context `viewport` | `null` → WYSIWYG，跟著實際視窗內容區 |
| `opt.deviceScaleFactor` | 像素密度 DPR | `--force-device-scale-factor` | 跟隨系統螢幕 DPR |

- **`window` 位置與大小可分開給**：只給 `{x,y}`（只挪位置）、只給 `{width,height}`（只改大小）、兩者都給、或都不給（→ `--start-maximized`）。x/y 必須成對、width/height 必須成對（Joi `.and`）。
- **預設不給 `viewport`（WYSIWYG）**：頁面邏輯尺寸 = 實際視窗內容區，截圖所見即視窗所見——這是控制座標的基礎，多數情況維持預設即可。只有需要「不論視窗多大都用固定邏輯尺寸渲染」時才明確給 `viewport`。
- **headless（預設 `opt.headless: true`）沒有實體視窗**：`/chrome/*` 路由（截圖、導頁、evaluate、chrome 級滑鼠鍵盤）照常運作；但 `/system/*` 系統級滑鼠鍵盤與系統截圖抓不到它，`window.x` / `window.y` 的視窗定位也失去意義。要走系統級操作或肉眼盯畫面時，送 `opt.headless: false`。
- **`deviceScaleFactor` 與 `viewport` 的搭配**：搭配明確 `viewport` 時，截圖輸出像素 = `viewport × deviceScaleFactor`（context DPR 才會被套上）；只給 `deviceScaleFactor`（viewport 維持 WYSIWYG）只改 Chrome 端渲染 DPR，不強制 context 尺寸。

> ⚠ 混合 DPI 多螢幕環境（各螢幕縮放比不同）下，`--force-device-scale-factor` 可能扭曲 `--window-position` 的落點、或讓視窗跨螢幕跳變。需要精準定位時優先在單一螢幕內操作，或先不給 `deviceScaleFactor` 驗證位置正確再加。

回應：
```json
{ "ok": true, "state": "open", "url": "https://example.com", "reused": false, "gotoOk": true, "gotoError": null }
```

| 欄位 | 說明 |
|---|---|
| `ok` | 成功必為 `true`；lifecycle 失敗（launch crash、timeout）才為 `false` |
| `state` | 操作完之後 chrome 的狀態（成功必為 `open`） |
| `url` | 分頁目前之網址。`gotoOk: false` 者視瀏覽器換上錯誤頁之早晚，可能仍為前一頁之網址，也可能已是 `chrome-error://chromewebdata/`；導頁成敗以 `gotoOk` 判斷 |
| `reused` | `true` 代表已有現存 chrome 被沿用（無 mode 或 mode=reuse 都可能） |
| `gotoOk` | 導頁是否成功（state-first 設計：失敗也算 Chrome 已開） |
| `gotoError` | gotoOk=false 時的錯誤訊息，為固定文字：`navigation failed: net::ERR_…`、`page.goto timeout[16000ms]`、`the operation timed out`、`the operation failed` 等 |

> 採 `waitUntil: 'commit'` + 15s timeout；只等 Chrome 接受導頁就返回，避免 PDF / 串流頁卡死。

```bash
# 預設 headless 開啟（無實體視窗，滿版邏輯尺寸）
curl -H "$AUTH" -X POST $HOST/chrome/open \
  -H 'Content-Type: application/json' \
  -d '{"url": "https://example.com"}'

# 有頭開啟（要用系統級滑鼠鍵盤 / 系統截圖，或要肉眼看畫面）
curl -H "$AUTH" -X POST $HOST/chrome/open \
  -H 'Content-Type: application/json' \
  -d '{"url": "https://example.com", "opt": {"headless": false}}'

# 已開就沿用
curl -H "$AUTH" -X POST $HOST/chrome/open \
  -H 'Content-Type: application/json' \
  -d '{"url": "https://example.com", "mode": "reuse"}'

# 關閉舊的再重開
curl -H "$AUTH" -X POST $HOST/chrome/open \
  -H 'Content-Type: application/json' \
  -d '{"url": "https://example.com", "mode": "replace"}'

# 自訂 user data 與視窗
curl -H "$AUTH" -X POST $HOST/chrome/open \
  -H 'Content-Type: application/json' \
  -d '{"url":"https://example.com","userData":"/tmp/chrome-test","window":{"x":0,"y":0,"width":470,"height":900}}'

# 固定頁面邏輯尺寸（viewport）＋ DPR：截圖輸出 = 800×600 × 2 = 1600×1200 px
curl -H "$AUTH" -X POST $HOST/chrome/open \
  -H 'Content-Type: application/json' \
  -d '{"url":"https://example.com","viewport":{"width":800,"height":600},"opt":{"deviceScaleFactor":2}}'
```

#### 2.2 查詢 Chrome 狀態

| 方法 | 路徑 |
|---|---|
| `GET` | `/chrome` |

```bash
curl -H "$AUTH" $HOST/chrome
```

回應永遠回 `state` 欄位，state 為 `open` 或 `closed`：

```json
// state === 'open'
{ "state": "open", "url": "https://example.com", "createdAt": "2026-04-19T...", "driver": "playwright" }

// state === 'closed'（含一般關閉與 chromium 異常死亡）
{ "state": "closed", "driver": "playwright" }

// state === 'closed' 且有殘留錯誤訊息（chromium 上次異常結束、啟動或關閉失敗）
{ "state": "closed", "lastError": "context closed unexpectedly", "driver": "playwright" }

// driver: 'plugin'，有受控分頁
{ "state": "open", "url": "https://example.com", "createdAt": "2026-04-19T...", "driver": "plugin", "plugin": { "connected": true, "browser": "chrome", "version": "156.0.8078.159", "input": "native", "evaluate": false } }

// driver: 'plugin'，外掛沒有連線
{ "state": "closed", "driver": "plugin", "plugin": { "connected": false, "browser": null, "version": null, "input": null, "evaluate": null } }
```

`plugin` 之各欄：`connected` 為外掛是否連線中（只在受控期間維持連線），`browser` 為 `chrome`、`edge` 或 `chromium`，`version` 為該瀏覽器之版本，`input` 為輸入之方式（`native` 為瀏覽器自己產生之事件），`evaluate` 為使用者是否勾選「允許執行程式碼」。

`lastError` 為固定文字：`context closed unexpectedly`、`close_failed: <固定文字>`（如 `close_failed: the operation failed`），或啟動失敗之 `error`（見[響應契約](#響應契約)）。主動關閉（`DELETE /chrome`、`mode: "replace"`）期間不會出現 `context closed unexpectedly`。`lastError` 保留到下一次成功開啟，或 `DELETE /chrome` 回 `closed: true`（確定關完，含啟動逾時後才出現之 Chrome，見 2.3）為止；回 `closed: false` 者不清除。其間啟動失敗者改記該次之原因。

`driver: 'plugin'` 之 `lastError` 為控制結束之原因，保留到下一次允許，或 `DELETE /chrome` 回 `closed: true` 為止：

| `lastError` | 原因 |
|---|---|
| `control was stopped in the browser extension` | 使用者按「停止」 |
| `debugging was cancelled in the browser` | 使用者按提示列之「取消」 |
| `the controlled tab was closed` | 分頁或瀏覽器關閉 |
| `the controlled tab crashed` | 分頁當掉 |
| `the controlled tab went to a page that cannot be controlled` | 進入不能控制之頁面 |
| `the browser extension is disconnected` | 連線中斷；60 秒內恢復者自動接續 |
| `the server is stopping` | 服務停止中 |

使用者改允許另一個分頁者，受控分頁直接換成該頁，`state` 仍為 `open`，沒有 `lastError`。

caller 可從 state 判斷下一步：
- `closed` → 打 `/chrome/open` 啟動
- `open` → 直接用 `/chrome/screenshot` 等業務操作

#### 2.3 關閉 Chrome

| 方法 | 路徑 |
|---|---|
| `DELETE` | `/chrome` |

回應：
```json
{ "ok": true, "closed": true }
```

`closed: false` 代表本來就沒開（會附 `reason: "closed"`），含 Chrome 已自行結束者；此時 `GET /chrome` 之 `lastError` 保留，仍看得到原因。

確定關完才回 `ok: true`，通常不到 1 秒，最多等 35 秒。關閉失敗或逾時未關完者回 500：
```json
{ "ok": false, "error": "failed to close chrome", "code": "CLOSE_FAILED", "retry": "never" }
```

此時 Chrome 可能仍在執行，`GET /chrome` 為 `state: "closed"`（已不能操作）並帶 `lastError: "close_failed: …"`。再送一次 `DELETE /chrome` 會繼續等同一次關閉：已關完者回 `closed: true` 並清除 `lastError`，否則仍為 `CLOSE_FAILED`。`POST /chrome/open` 不受此限，可直接再開。啟動逾時而 Chrome 之後才出現者，服務會隨即關閉它；尚未確定關完時，`DELETE /chrome` 之處置同上。

#### 2.4 網頁截圖（僅 viewport）

| 方法 | 路徑 |
|---|---|
| `POST` | `/chrome/screenshot` |

回應：
```json
{ "ok": true, "image": "iVBOR...(base64)...", "format": "png" }
```

> 只截 viewport 內容；要截整個桌面（含 Chrome 框、taskbar）用 [3.1 系統截圖](#31-系統截圖)。

#### 2.5 導頁

| 方法 | 路徑 |
|---|---|
| `POST` | `/chrome/navigate` |

Body：
```json
{ "url": "https://example.com" }
```

回應（成功）：
```json
{ "ok": true, "url": "https://example.com" }
```

回應（goto 失敗，例如 DNS 錯、網路錯；HTTP 500）：
```json
{ "ok": false, "error": "navigation failed: net::ERR_NAME_NOT_RESOLVED", "code": "UNKNOWN", "retry": "never" }
```
（導頁逾時 → 504 `code: "TIMEOUT", retry: "after_1s"`；期間 Chrome 關閉 → 503 `code: "CHROME_NOT_OPEN", retry: "after_recovery"`）

> `url`（成功時）是實際載入的 URL（從 `page.url()` 取，反映 redirect 後最終位址）。
> 與 `/chrome/open` 不同：navigate 失敗時直接走統一 `{ ok: false, error, code, retry }` 格式（不再回 `gotoOk: false` 的半成功）。`/chrome/open` 仍保留 `gotoOk` 因為 lifecycle 與 navigate 是兩件事（chrome 已開即視為 lifecycle 成功）。
> 採 `waitUntil: 'commit'` + 15s timeout。

#### 2.6 執行 JavaScript

| 方法 | 路徑 |
|---|---|
| `POST` | `/chrome/evaluate` |

> ⚠ **預設關閉**：未開啟時回 `403 { "ok": false, "code": "EVALUATE_DISABLED", ... }`（需先通過 token 驗證，且先於 payload 驗證）。此端點可在受控頁面執行任意 JS，請僅於需要時開啟：`node g.mjs --evaluate`、環境變數 `SCREENCTL_ENABLE_EVALUATE=1`，或程式內 `WScreenctl({ enableEvaluate: true })`。啟動時會印出警告。

Body：
```json
{ "script": "document.title" }
```

回應（成功）：
```json
{ "ok": true, "result": "Example Domain" }
```

回應（5s timeout；HTTP 504）：
```json
{ "ok": false, "error": "evaluate timeout[5000ms]", "code": "TIMEOUT", "retry": "after_1s" }
```

回應（腳本自己之錯誤；HTTP 500，`error` 為其原文）：
```json
{ "ok": false, "error": "page.evaluate: ReferenceError: foo is not defined", "code": "UNKNOWN", "retry": "never" }
```

| 欄位 | 說明 |
|---|---|
| `ok` | script 是否成功執行（語法 / runtime / timeout 任一失敗為 `false`） |
| `result` | 成功時為 script 回傳值（`ok: false`，或回傳值為 `undefined` 時無此欄位）；無法轉為 JSON 者（如 BigInt）回 500 `BAD_RESPONSE` |
| `error` / `code` / `retry` | 失敗時的統一錯誤格式（見[響應契約](#響應契約)） |

> 5 秒 timeout：腳本沒有在時限內結束者（如永不 resolve 的 Promise），回 504 `{ ok: false, error: "evaluate timeout[5000ms]" }`。
> ⚠ timeout 只是讓 HTTP request 結束，**頁面內 JS 仍可能在 chromium 中繼續跑**。若 caller 的 script 進入無限迴圈，建議用 `mode: 'replace'` 重啟 chrome。

⚠️ **`script` 是 expression，不是 statement**（Playwright `page.evaluate` 語意）：

- ❌ `"const x = 1; x"`
- ✅ `"1 + 1"`
- ✅ 回傳物件外加括號：`"({url: location.href, title: document.title})"`
- ✅ 多行寫 IIFE：`"(() => { const a = 1; const b = 2; return a + b })()"`

---

### 3. 系統級控制

> 影響整個桌面，會與其他程式互動。座標基於整個螢幕的左上角。
>
> 本節 7 條端點（`/screenshot`、`/mouse/*`、`/keyboard/*`）可整批關閉：`enableSystem: false`／`SCREENCTL_ENABLE_SYSTEM=0`／`node g.mjs --no-system`，關閉後回 `403 { "ok": false, "code": "SYSTEM_DISABLED" }`（須先通過 token 驗證）並記入[操作紀錄](#操作紀錄audit-log)；`/chrome/*`（含頁面級滑鼠鍵盤）不受影響。每次呼叫（含被拒絕者）都會留下操作紀錄，`/keyboard/type` 只記文字長度。

#### 3.1 系統截圖

| 方法 | 路徑 |
|---|---|
| `POST` | `/screenshot` |

Body（皆選填）：
```json
{ "region": { "x": 100, "y": 100, "width": 800, "height": 600 } }
```

不傳 `region` 則截整個桌面。

```bash
# 全螢幕
curl -H "$AUTH" -X POST $HOST/screenshot \
  -H 'Content-Type: application/json' -d '{}'

# 區域
curl -H "$AUTH" -X POST $HOST/screenshot \
  -H 'Content-Type: application/json' \
  -d '{"region":{"x":100,"y":100,"width":800,"height":600}}'
```

#### 3.2 滑鼠

`button` 欄位：`1`=左鍵（預設）、`2`=中鍵、`3`=右鍵。

| 方法 | 路徑 | Body |
|---|---|---|
| `POST` | `/mouse/click` | `{ x, y, button? }` |
| `POST` | `/mouse/dblclick` | `{ x, y }` |
| `POST` | `/mouse/drag` | `{ fromX, fromY, toX, toY, button? }` |
| `POST` | `/mouse/scroll` | `{ x, y, direction, amount? }` |

`/mouse/scroll` 的 `direction`：`"up"` / `"down"`，`amount` 預設 3。

```bash
# 左鍵點 (960, 540)
curl -H "$AUTH" -X POST $HOST/mouse/click \
  -H 'Content-Type: application/json' -d '{"x":960,"y":540}'

# 右鍵點
curl -H "$AUTH" -X POST $HOST/mouse/click \
  -H 'Content-Type: application/json' -d '{"x":960,"y":540,"button":3}'

# 雙擊
curl -H "$AUTH" -X POST $HOST/mouse/dblclick \
  -H 'Content-Type: application/json' -d '{"x":960,"y":540}'

# 拖曳
curl -H "$AUTH" -X POST $HOST/mouse/drag \
  -H 'Content-Type: application/json' \
  -d '{"fromX":100,"fromY":200,"toX":500,"toY":200}'

# 向下滾 5 格
curl -H "$AUTH" -X POST $HOST/mouse/scroll \
  -H 'Content-Type: application/json' \
  -d '{"x":960,"y":540,"direction":"down","amount":5}'
```

#### 3.3 鍵盤

| 方法 | 路徑 | Body |
|---|---|---|
| `POST` | `/keyboard/key` | `{ keys }` |
| `POST` | `/keyboard/type` | `{ text }` |

##### `/keyboard/key` — 特殊鍵 / 組合鍵

採 **xdotool 風格**，組合鍵用 `+` 連接。內建 alias 正規化（`Enter` / `Esc` / `Backspace` / `PageUp` / `Control` / `Win` 等都會自動轉成標準寫法），caller 寫法寬鬆。

```bash
# 單鍵
curl -H "$AUTH" -X POST $HOST/keyboard/key \
  -H 'Content-Type: application/json' -d '{"keys":"Return"}'

# Ctrl+A
curl -H "$AUTH" -X POST $HOST/keyboard/key \
  -H 'Content-Type: application/json' -d '{"keys":"ctrl+a"}'

# Alt+F4
curl -H "$AUTH" -X POST $HOST/keyboard/key \
  -H 'Content-Type: application/json' -d '{"keys":"alt+F4"}'

# Win+R（執行對話框）
curl -H "$AUTH" -X POST $HOST/keyboard/key \
  -H 'Content-Type: application/json' -d '{"keys":"super+r"}'
```

可用之鍵名如下，大小寫不拘，Linux 與 Windows 相同：

| 鍵位 | 標準寫法 | 也接受 |
|---|---|---|
| Enter | `Return` | `Enter` |
| Esc | `Escape` | `Esc` |
| Tab | `Tab` | — |
| 空白 | `space` | — |
| 退格 | `BackSpace` | — |
| 刪除 | `Delete` | `Del` |
| 插入 | `Insert` | `Ins` |
| 行首、行尾 | `Home`、`End` | — |
| 方向鍵 | `Up`、`Down`、`Left`、`Right` | — |
| 上一頁 | `Page_Up` | `PageUp`、`pgup`、`Prior` |
| 下一頁 | `Page_Down` | `PageDown`、`pgdn`、`Next` |
| 鎖定鍵 | `Caps_Lock`、`Num_Lock`、`Scroll_Lock` | `CapsLock`、`NumLock`、`ScrollLock` |
| 列印螢幕、暫停 | `Print`、`Pause` | `PrintScreen` |
| 功能鍵 | `F1` ~ `F24` | — |
| 單一可印字元 | 字元本身，如 `a`、`5`、`-`、`/`、`中` | — |
| Ctrl | `ctrl` | `Control`、`Control_L`、`Control_R` |
| Shift | `shift` | `Shift_L`、`Shift_R` |
| Alt | `alt` | `Alt_L`、`Alt_R` |
| Win / Cmd | `super` | `Super_L`、`Super_R`、`Meta`、`Win` |

寫法為 `修飾鍵+…+鍵`：最後一段為任一鍵名或單一可印字元，前面各段須為表末四列之修飾鍵；各段前後之空白忽略。不合者（不認得之名稱、`a+b`、`ctrl+`）回 400 `VALIDATION`、`"keys" has an unknown key name`，不送出任何按鍵。`+` 為分隔字元，要按加號用 `shift+=`。emoji 等以兩個 UTF-16 單位組成之字元不能當鍵名，請用 `/keyboard/type`。

##### `/keyboard/type` — 輸入文字

ASCII 與非 ASCII（中文 / emoji）皆可。Linux 用 `xdotool type` + `xdotool key U<codepoint>`；Windows 用 AHK `SendText`。**不使用剪貼簿**。換行（`\n`、`\r`、`\r\n`）各為一次 Enter。

```bash
# 英文
curl -H "$AUTH" -X POST $HOST/keyboard/type \
  -H 'Content-Type: application/json' -d '{"text":"hello world"}'

# 中文
curl -H "$AUTH" -X POST $HOST/keyboard/type \
  -H 'Content-Type: application/json' -d '{"text":"你好世界"}'
```

**逾時**：整個請求之時限為 30 秒，每字另加 100 毫秒，至多 300 秒（見[同時執行與等候](#同時執行與等候)）；到期回 504 `TIMEOUT`，Linux 之其餘各段不再送出，已送出之文字不收回。

**各段之逾時（Linux）**：`xdotool type` 逐字按鍵，耗時與字數成正比，故另有逾時依該段文字長度增加：

```
逾時毫秒 = min(300000, 5000 + 30 × 字數)
```

- 5000 ms 為基底（行程啟動、顯示器連線與收尾之餘裕，也是 `key`、滑鼠、截圖等其他呼叫之固定逾時）。
- 每字 30 ms：xdotool 預設按鍵間隔為 12 ms，取 2.5 倍，為載入較重之桌面留餘裕。固定 5 秒時，約 160 字以上之文字即使 xdotool 運作正常也會被判逾時。
- 上限 300000 ms（5 分鐘，約 9,800 字之 ASCII 段落即達上限）：避免卡住之 xdotool 無限期占住該次請求。超長文字請分次送出。
- 文字依 ASCII 與非 ASCII 切段，**各 ASCII 段各自計時**（非 ASCII 字元走 `xdotool key U<codepoint>`，每次固定 5 秒）。
- 失敗時 HTTP `error` 與服務端 console 只有固定詞彙，**不含打字內容、引數或指令列**（打字內容可能是密碼；開啟 `logDetail` 者之 console 亦同，Linux 後端之錯誤本身即不含）：`xdotool timeout`（504、`code: "TIMEOUT"`、`retry: "after_1s"`）、`xdotool unavailable`（找不到 xdotool）、`xdotool failed`（其餘失敗）；後兩者回 500、`code: "UNKNOWN"`、`retry: "never"`。逾時只看後端自己之逾時結果，**打字內容含 "timeout" 字樣不會被誤判為逾時**。截圖（`import`）與其他 Linux 呼叫同此詞彙。

---

### 4. Chrome 頁面級控制

> 透過 Playwright 注入頁面，**只影響當前 Chrome 頁面**，不會影響桌面其他 app。座標為 viewport CSS 像素（左上角為原點）。

#### 4.1 頁面截圖

見 [2.4](#24-網頁截圖僅-viewport)（僅 viewport）。

#### 4.2 滑鼠

`button` 欄位：`1`=左鍵（預設）、`2`=中鍵、`3`=右鍵。

| 方法 | 路徑 | Body |
|---|---|---|
| `POST` | `/chrome/mouse/click` | `{ x, y, button? }` |
| `POST` | `/chrome/mouse/dblclick` | `{ x, y }` |
| `POST` | `/chrome/mouse/drag` | `{ fromX, fromY, toX, toY, button? }` |
| `POST` | `/chrome/mouse/scroll` | `{ x, y, direction, amount? }` |

`/chrome/mouse/scroll` 的 `direction`：`"up"` / `"down"` / `"left"` / `"right"`，`amount` 預設 3。內部以 `step=100` 像素轉成 dx/dy 餵 `page.mouse.wheel()`。

```bash
# 點頁面 (560, 496)
curl -H "$AUTH" -X POST $HOST/chrome/mouse/click \
  -H 'Content-Type: application/json' -d '{"x":560,"y":496}'
```

#### 4.3 鍵盤

採 **Playwright 鍵語法**（與系統級不同！）：

```bash
# 單鍵
curl -H "$AUTH" -X POST $HOST/chrome/keyboard/key \
  -H 'Content-Type: application/json' -d '{"keys":"Enter"}'

# Ctrl+A（注意大寫的 Control，與系統級的 ctrl 不同）
curl -H "$AUTH" -X POST $HOST/chrome/keyboard/key \
  -H 'Content-Type: application/json' -d '{"keys":"Control+A"}'

# 輸入文字
curl -H "$AUTH" -X POST $HOST/chrome/keyboard/type \
  -H 'Content-Type: application/json' -d '{"text":"Hello 世界"}'
```

| 鍵位 | Playwright 名稱 |
|---|---|
| Enter / Tab / Escape | `Enter` / `Tab` / `Escape` |
| 退格 / 刪除 / 空白 | `Backspace` / `Delete` / `Space` |
| 方向鍵 | `ArrowUp` / `ArrowDown` / `ArrowLeft` / `ArrowRight` |
| 功能鍵 | `F1` ~ `F12` |
| Modifier | `Control` / `Shift` / `Alt` / `Meta` |

> `/chrome/keyboard/type` 之英數與常用符號逐字觸發 `keydown`、`keyup`；其餘字元（如中文）直接輸入，**不觸發**。頁面之熱鍵、組合鍵用 `/chrome/keyboard/key`。

---

### 典型流程範例

#### 開頁面 → 截圖 → 點按鈕 → 輸入

```bash
HOST=http://127.0.0.1:7000
AUTH="Authorization: Bearer $(cat ~/.w-screenctl/token-7000)"

# 1. 開 Chrome
curl -H "$AUTH" -X POST $HOST/chrome/open \
  -H 'Content-Type: application/json' \
  -d '{"url":"https://example.com","mode":"reuse"}'

# 2. 用 evaluate 查欄位實際座標（別目測截圖；須以 --evaluate 啟動）
curl -H "$AUTH" -X POST $HOST/chrome/evaluate \
  -H 'Content-Type: application/json' \
  -d '{"script":"Array.from(document.querySelectorAll(\"input\")).map(i=>{const r=i.getBoundingClientRect();return {type:i.type,x:Math.round(r.x+r.width/2),y:Math.round(r.y+r.height/2)}})"}'

# 3. 頁面內點欄位 + 輸入
curl -H "$AUTH" -X POST $HOST/chrome/mouse/click \
  -H 'Content-Type: application/json' -d '{"x":560,"y":496}'
curl -H "$AUTH" -X POST $HOST/chrome/keyboard/type \
  -H 'Content-Type: application/json' -d '{"text":"admin"}'

# 4. 頁面截圖確認
curl -H "$AUTH" -X POST $HOST/chrome/screenshot
```

#### 切換到其他 app（系統級操作）

```bash
HOST=http://127.0.0.1:7000
AUTH="Authorization: Bearer $(cat ~/.w-screenctl/token-7000)"

# 1. 系統級 Win+R（叫出執行對話框）
curl -H "$AUTH" -X POST $HOST/keyboard/key \
  -H 'Content-Type: application/json' -d '{"keys":"super+r"}'

# 2. 系統級輸入
curl -H "$AUTH" -X POST $HOST/keyboard/type \
  -H 'Content-Type: application/json' -d '{"text":"notepad"}'

# 3. Enter
curl -H "$AUTH" -X POST $HOST/keyboard/key \
  -H 'Content-Type: application/json' -d '{"keys":"Return"}'

# 4. 全螢幕截圖
curl -H "$AUTH" -X POST $HOST/screenshot \
  -H 'Content-Type: application/json' -d '{}'
```

---

### 實務上的坑 / 最佳實踐

1. **不要靠截圖猜頁面元素座標**
   截圖像素與 CSS 像素不一定 1:1（DPR、縮放、zoom）。座標一律用 `/chrome/evaluate` 查 `getBoundingClientRect()` 算中心點。

2. **視窗大小變了 → 舊座標全失效**
   每段新操作前重新查座標。

3. **按鈕 `disabled` / `opacity:0.5` 要先驗**
   SPA 登入鈕常在驗證前 disabled，點了沒反應也不報錯。先 evaluate 確認 `getComputedStyle(el).opacity === "1"` 與 `!el.disabled`。

4. **`evaluate` 的 script 是 expression**
   - ❌ `"return 1"` / `"const x = 1; x"`
   - ✅ `"1 + 1"` / `"({a:1})"` / `"(()=>{...})()"`

5. **頁面導航後等 DOM 穩定**
   `waitUntil: 'commit'` 只等 Chrome 接受導頁，**SPA 動態內容可能還沒渲染**。最穩做法：evaluate 輪詢檢查目標元素存在再操作。

6. **SingletonLock 衝突**
   若 `userData` 指向系統 Chrome profile（如 `~/AppData/Local/Google/Chrome/User Data`），**必須先完全關閉個人 Chrome**，否則 `launchPersistentContext` 會卡住。建議用獨立 profile。

7. **Chrome 已開時重複 `/chrome/open`**
   預設行為即 idempotent reuse（回 `reused: true`，不報錯）；給不同 `url` 會自動 navigate。要強制重開請帶 `mode: "replace"`。

8. **page 卡死自救（runaway script / 惡意網頁）**
   兩種情境會把 page 主執行緒卡住：
   - `/chrome/evaluate` 送出含無限迴圈或重 sync 計算的 script（API 於 5s 後回 504，但 page 仍卡）
   - `/chrome/navigate` 到含 `<script>while(true){}</script>` 之類的網頁（API 立刻回 `ok:true`，但 page 卡）

   **徵兆**：後續所有 `/chrome/*`（screenshot / mouse / keyboard / evaluate / navigate）都逾時（504 `TIMEOUT`），或因前面之操作逾時而久候。
   **恢復**：`DELETE /chrome` → 等回 `ok: true` → `POST /chrome/open` 重開。server 不會自動救卡死的 page，由 caller 觀察徵兆後重啟。

9. **輸入前先確定 focus**
   `/chrome/keyboard/type` 送到目前 focus 的元素；沒 focus 會打到空氣。先 click 對欄位中心，或 evaluate 呼叫 `el.focus()`。

10. **清空已有文字**
    click 聚焦 → `Control+A` → `Delete` → type 新值。

11. **系統 vs 頁面鍵盤語法不同**
    系統級用 xdotool 風格（`Return` / `ctrl+v`），頁面級用 Playwright 風格（`Enter` / `Control+V`）。**別混用**。

---

### 限制

- 僅支援**單一 Chrome、單一 page**；不支援多 tab 並行、多 context。外掛驅動之限制見[以外掛操作使用者自己之瀏覽器](#以外掛操作使用者自己之瀏覽器)
- 同類之輸入一次只執行一個；同時執行數、等候數與時限見[同時執行與等候](#同時執行與等候)。時限為固定值，不能設定
- 逾時只停止等待，不能中止已送出之動作或外部程式；系統級之拖曳與組合鍵逾時後不補做放開，重送前先確認桌面狀態
- `/chrome/keyboard/type` 只有英數與常用符號會觸發 `keydown`、`keyup`；其餘字元（如中文）直接輸入，不觸發
- Linux 系統級需安裝 `xdotool` 與 `imagemagick`
- Windows 系統級依賴 `w-mousekey`（內含 AHK 64-bit）

---

## 自動啟動 / 部署

`service/` 提供兩平台開機自動啟動設定檔，皆執行專案根目錄的 `g.mjs`：

```
service/
├── screenctl-linux.service    Linux systemd unit
└── screenctl-win.xml           Windows 工作排程設定檔
```

### Linux（systemd）

設定檔：[service/screenctl-linux.service](service/screenctl-linux.service)

#### 安裝前要客製的欄位

| 欄位 | 預設值 | 改成 |
|---|---|---|
| `User` | `YOUR_USERNAME` | 執行此服務的 Linux 使用者（用 `whoami` 查） |
| `WorkingDirectory` | `/opt/screenctl` | 專案根目錄絕對路徑（含 `g.mjs`） |
| `ExecStart` | `/usr/bin/node g.mjs` | node 路徑用 `which node` 確認 |
| `Environment=DISPLAY=:99` | 預設保留 | headless 環境刪除；有 X server / VNC 才需要 |
| `After / Requires=vnc.service` | 預設保留 | 沒有 VNC service 就刪掉這兩行 |
| `Environment=SCREENCTL_TOKEN_FILE=…` | `/home/YOUR_USERNAME/.config/screenctl/token` | 把 `YOUR_USERNAME` 改成同一使用者 |

單元已預設**只綁本機**（`SCREENCTL_HOST=127.0.0.1`）且**token 由檔案提供**；`/chrome/evaluate` 預設關閉，需要時取消註解 `Environment=SCREENCTL_ENABLE_EVALUATE=1`。建議先建好 token 檔（固定 token，重啟不變；未建則首次啟動自動產生並寫入，權限 `0600`）：

```bash
sudo -u YOUR_USERNAME install -d -m 700 /home/YOUR_USERNAME/.config/screenctl
openssl rand -base64 32 | sudo -u YOUR_USERNAME tee /home/YOUR_USERNAME/.config/screenctl/token > /dev/null
sudo chmod 600 /home/YOUR_USERNAME/.config/screenctl/token

# 呼叫端取用
TOKEN=$(cat /home/YOUR_USERNAME/.config/screenctl/token)
curl -H "Authorization: Bearer $TOKEN" http://127.0.0.1:7000/chrome
```

#### 安裝 / 啟動

```bash
sudo cp service/screenctl-linux.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now screenctl-linux
```

#### 操作

```bash
sudo systemctl status   screenctl-linux
sudo systemctl restart  screenctl-linux
sudo systemctl stop     screenctl-linux
sudo systemctl disable  screenctl-linux       # 取消開機自啟
journalctl -u screenctl-linux -f              # 跟 log
```

#### 移除

```bash
sudo systemctl disable --now screenctl-linux
sudo rm /etc/systemd/system/screenctl-linux.service
sudo systemctl daemon-reload
```

---

### Windows（工作排程）

設定檔：[service/screenctl-win.xml](service/screenctl-win.xml)

#### 為什麼用工作排程而不是 Windows Service

系統級 mouse/keyboard（透過 w-mousekey / AHK）必須跑在**互動式 desktop session**。Windows Service 預設跑在 session 0 沒有 desktop，AHK 送鍵會無效。工作排程可指定「使用者登入時」觸發，自然有 desktop。

#### 安裝前要客製的欄位

| 欄位 | 預設值 | 改成 |
|---|---|---|
| `<Command>` | `C:\Program Files\nodejs\node.exe` | Node.js 執行檔絕對路徑 |
| `<Arguments>` | `g.mjs` | 保留即可（已是預設啟動腳本） |
| `<WorkingDirectory>` | `C:\screenctl` | 專案根目錄絕對路徑 |

要覆寫 `PORT` / `CHROME_USER_DATA` 等環境變數，把 `<Command>` 改成 `cmd.exe`、`<Arguments>` 包成 `/c set PORT=8000 && node g.mjs`。

設定檔已採安全預設，**不需改動即只綁本機並要求 token**：

- `g.mjs` 預設監聽 `127.0.0.1`；每次啟動自動產生 token，寫入執行此工作之使用者的 `%USERPROFILE%\.w-screenctl\token-<port>`（啟動輸出不印 token 全文）。呼叫端取用：`(Get-Content "$HOME\.w-screenctl\token-7000").Trim()`。
- 要固定 token（重啟不變）：`<Arguments>` 改為 `g.mjs --token-file C:\Users\你的使用者\.w-screenctl\token.txt`（檔案存在則讀取，不存在則首次啟動自動產生並寫入；請存為 UTF-8／ASCII，且勿放在 `C:\` 根目錄下之共用資料夾）。XML 註解內不可出現連續兩個減號，故設定檔內以文字說明，旗標寫法以本節為準。
- `/chrome/evaluate` 預設關閉；需要時 `<Arguments>` 加 `--evaluate`。

#### 安裝 / 啟動（管理員 cmd）

```cmd
schtasks /create /tn "screenctl-api" /xml service\screenctl-win.xml
schtasks /run    /tn "screenctl-api"
```

#### 操作

```cmd
schtasks /run    /tn "screenctl-api"     啟動
schtasks /end    /tn "screenctl-api"     停止
schtasks /query  /tn "screenctl-api" /v  看狀態
```

也可在「工作排程器」GUI 中找到 `screenctl-api` 進行管理。

#### 移除

```cmd
schtasks /end    /tn "screenctl-api"
schtasks /delete /tn "screenctl-api" /f
```

#### 觸發行為

- 預設 `<LogonTrigger>`：任一使用者登入即啟動，登入後延遲 5 秒
- 程序異常結束時，每 1 分鐘自動重試，最多 999 次
- 若要綁定特定使用者：在 `<LogonTrigger>` 加 `<UserId>DESKTOP-XXX\username</UserId>`
- 若要改成「開機觸發」（無人登入時）：`<LogonTrigger>` 換成 `<BootTrigger>`，但會失去 desktop（系統級 mouse/keyboard 失效）

## Documentation
To view documentation or get support, visit [docs](https://yuda-lyu.github.io/w-screenctl/WScreenctl.html).
