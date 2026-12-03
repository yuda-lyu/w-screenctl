# 現況(state)

只記現況、不寫過程(過程見 `sgud/exp/experience.md`);藍圖見 `sgud/rule/rulebook.md`.最後更新:2026-12-04(sc860:套件入口只匯出啟動函式,EXP-01).`package.json` 版本 1.0.84(本輪未改版、未發布);相依 `@hapi/hapi` ^21.4.14、`joi` ^18.3.2、`w-mousekey` ^1.0.99、`w-playwright` ^1.0.9(實裝帶入 `playwright-core` 1.65.1)、`wsemi` ^1.9.97;**不依賴 `playwright`**.

## 功能狀態

| 功能 | 狀態 | 規則帳本 | 測試檔 | 已知缺口/待辦 |
|---|---|---|---|---|
| Chrome 生命週期(`/chrome/open`、`GET/DELETE /chrome`)、頁面操作(截圖、導頁、evaluate、頁面級滑鼠鍵盤) | 完成(本輪僅加閘門,語意未動) | — | `chromeManager`、`chromeRss`、`errClassify`、`routeFactory`、`bootRoutes`;`momo.e2e`(有頭＋外網,預設略過) | — |
| Chrome 啟動經 w-playwright(唯一啟動點 `chromeManager._launch` → `wpw.launchChromiumPersistent`;命令列恰一個 `--disable-features`=Playwright 預設＋`AutofillAiWalletPrivatePasses`＋`Translate`;錯誤為 w-playwright 固定詞彙) | 完成(2026-11-13,pm-sc;含外審 terra 修正);以替身、headless shell 與副本建置之 dist 冒煙驗證接線,**真 Chrome(有頭)未驗** | PW-01～PW-05 | `unit-chromeLaunch`(16)、`api-chromeLaunch`(7,其一真啟動 headless shell);`momo.e2e`(`before` 起一次、`after` 以 `ChromeManager.shutdown` 關閉、Windows 錯誤密碼次數前後比對;未跑) | 待主控於守門監看下以 `WSCREENCTL_E2E_REAL=1` 跑 `momo.e2e`(真 Chrome 有頭,增量須 0);`E_PW_VERSION`、`E_LOGON_GUARD`、本套件 20 秒期限三格未測;登入守門佇列與本套件期限之交錯為已知限制(帳本 PW-03);`momo.e2e` 檔名未依 `e2e-` 前綴、預設埠 8080(既有,未改) |
| 預設全套不開有頭／安裝版瀏覽器、不外連 | 完成(2026-12-04,sc859):`momo.e2e` 改 `WSCREENCTL_E2E_REAL=1` 明示開啟;`chromeManager` 之 shutdown 案裝替身;驗證工具 `test/tools/launchGuard.mjs`(攔截＋紀錄＋彙總)與 `launchGuardSelftest.mjs`(預設測試不載入) | PW-05、PW-06 | `momo.e2e`、`chromeManager` | 守門只攔 node 行程所起之子行程與連線(瀏覽器自身以 host-resolver-rules 與 net-log 處理);守門非預設掛載,新增測試後須照 PW-06 之指令再驗一次 |
| 系統級 `/screenshot`、`/mouse/*`、`/keyboard/*`(Windows: w-mousekey/AHK;Linux: xdotool+ImageMagick) | 完成;維持開啟,受 token 保護 | SEC-07 | `keyAlias`;閘門由 `api-security` 驗(以 Joi 400 判斷通過,不實際操作桌面) | 真實鍵鼠實際動作未於本輪重測(程式路徑未動) |
| 預設只綁本機 | 完成 | SEC-01 | `unit-security`、`api-security` R01、`api-security-g` | — |
| Bearer token(定時比較)、`/health` 免 token、未註冊路徑 | 完成 | SEC-02/03 | `unit-security`、`api-security` R02~R04 | 未註冊路徑與預檢走 Hapi 特殊路由,無 token 時回 404 而非 401(無 handler 執行,已鎖定於測試) |
| token 來源/自動產生/token 檔 | 完成 | SEC-09/11 | `unit-security`、`api-security` R09/R11、`api-security-g` | POSIX 0600 僅在 POSIX 驗(本機 Windows 測試略過 2 條);Windows 依資料夾 ACL(已載於 README/SECURITY) |
| CORS 預設關、Origin 白名單、Host 檢查 | 完成 | SEC-04/05/06 | `api-security` R05/R06/R10、`api-security-g` | 非迴路綁定時 Host 不檢查(刻意,需 `allowedHosts` 才啟用);該情形下格式異常之 Host 由 Hapi 21.4.13 先行回 400 且不寫紀錄(見下列 SEC-14) |
| Hapi 21.4.13 先行 Host 驗證之調適(格式異常 Host 仍為本套件 403 FORBIDDEN_HOST 並寫一筆操作紀錄) | 完成(2026-11-12):`gate.onPreResponse`(公開 API)＋`hostVerdict` 單一判定＋`Hapi.server({ info: { remote: true } })` | SEC-14、SEC-06、AUD-04/05 | `unit-security`(R06 五案)、`api-security`(R06 四案)、`api-audit`(A02/A03、A01/A02 三案) | 已知落差:非迴路又未設 `allowedHosts` 時 Hapi 對格式異常 Host 回 400 且不寫紀錄(只有 unit 覆蓋);`:authority` 不一致之 400 在 HTTP/1.1 listener 不可達;改用 HTTP/2 listener 須重評 |
| `/chrome/evaluate` 預設關 | 完成(403 `EVALUATE_DISABLED`) | SEC-07 | `api-security` R07、`api-security-g` | — |
| 非迴路綁定須 token 才啟動 | 完成 | SEC-08 | `unit-security`、`api-security` R08、`api-security-g` | 「非迴路 + token 實際綁定」不在測試實跑(Windows 防火牆對話框風險),僅 unit 覆蓋 |
| 操作紀錄(預設開):每次控制動作與被拒絕請求各一行 JSONL,參數摘要不含機敏內容 | 完成(screenctl-run02) | AUD-01~05、AUD-07 | `unit-audit`、`api-audit`、`api-security-g` | 紀錄檔 0600/目錄 0700 僅在 POSIX 驗(本機 Windows 略過);輪替失敗時丟棄新紀錄(維持有界);非防竄改;來源 IP 為 socket 位址(不信 `X-Forwarded-For`) |
| 系統級端點可關閉(`enableSystem`／`SCREENCTL_ENABLE_SYSTEM=0`／`--no-system`) | 完成;預設開(與 run01 一致) | AUD-06 | `api-audit`、`unit-audit`、`api-security-g` | 真實滑鼠鍵盤動作不在測試中實跑(替身驗證) |
| `g.mjs` 旗標(`--host --token-file --evaluate --allow-origin --allow-host --no-system --no-audit-log --audit-log-file --help`) | 完成;刻意無 `--token` | SEC-11、AUD-05/06 | `api-security-g` | — |
| `service/`(systemd、工作排程) | 已改為本機綁定 + token 由檔案/環境變數 | — | 無自動測試(設定檔) | 未於真實 systemd/排程器實跑 |
| README(安全預設、Upgrade Notes)、`SECURITY.md`、JSDoc | 完成 | — | — | `docs/` 由發布流程重建(未於本輪更新);`dist/` 已於 sc860 以 `toolg/gDistRollup.mjs` 重建 |
| 套件匯出形狀:入口只有預設匯出,`require('w-screenctl')`／純 Node `import` 直接得啟動函式(破壞性:移除具名匯出 `errResponse`) | 完成(2026-12-04,sc860) | EXP-01 | `unit-exports` | 全部自有套件之 `src`／`server`／`test` 無任何程式取用 `errResponse`／`.default`(6 套件僅宣告 devDependency);`momo.e2e` 未跑 |
| 計時器相關測試(事件同步;2026-10-30 tm-screenctl) | 完成:`api-audit`(32 個 sleep／輪詢站點→0)、`api-security-g`(`waitUp` 競爭子行程 exit、稽核落檔改 `fs.watch`、否定窗改後續請求界定)、`chromeManager`(queue 閘門、`_withDeadline` 補清計時器斷言)、`momo.e2e`(`sleep(5000)`→`readyState` 與截圖非空白之條件式重試);負載試驗工具 `test/tools/loadTrial.mjs`、`loadPreload.mjs`(整份複製自 wsemi 1.9.33 `test/tools/`,與 wsemi 版位元組全等,環境變數 `WSEMI_LT_*`,不退出失敗鍵 `(mocha did not exit)`,`--run-max` 預設 900 秒;已以本套件用法實跑);測試輔助 `respTap.mjs`、`fileWait.mjs` | TM-01~TM-08 | `api-audit`、`api-security-g`、`chromeManager`、`momo.e2e` | 沒有新增 `opt.onTrace`(稽核寫入器同步且無計時器,src 零改動);已知限制:計時器遲發之重複寫入僅由「收尾」總量守恆案抓,稽核寫入器若改非同步須先加 src 觀察回調;`momo.e2e` 有頭＋外網(預設略過),不納入負載試驗 |

## 最近一次驗證

- 2026-12-04(sc860,套件匯出形狀):全套 `npm test` 一次(守門掛於 npm script 內全部 node 行程)**336 passing / 8 pending / 0 failing**(pending 名單同 sc859;新增 `unit-exports` 3 案);守門彙總:攔下 0、瀏覽器啟動僅受管 headless shell 1 次、非本機連線 0;錯誤密碼次數前後皆 0;修前紅 3/3,變異 5/5;`dist` 重建只動主入口之 `.umd.js`／`.map`;`npm pack` 115 檔、乾淨目錄(解析守門)`import`／`require` 皆得函式、起服務 `/health` 200、路由 20.
- 2026-12-04(sc859,預設全套不開有頭／安裝版瀏覽器、不外連):全套 `npm test` 一次(守門掛於 npm script 內全部 node 行程)**333 passing / 8 pending / 0 failing**(pending=`momo.e2e` 4 案＋POSIX 專屬 4 案);守門彙總:攔下 0、瀏覽器啟動僅受管 headless shell 1 次(`api-chromeLaunch` PW-04,net-log 無任何請求)、非本機連線 0;錯誤密碼次數前後皆 0;`momo.e2e` 開關 6 格相符(開啟格以替身驗接線,未啟動真 Chrome);`chromeManager` shutdown 案之變異轉紅;`toolg/gDistRollup.mjs` 重建之 `dist` 與版控內一致;`npm pack` 114 檔、乾淨目錄安裝後匯出與 `/health` 通過.
- 2026-11-13(pm-sc,改經 w-playwright;含外審修正):非瀏覽器全套 13 檔(前 11 檔＋`unit-chromeLaunch`、`api-chromeLaunch`)修前 **310 passing / 4 pending / 0 failing** → 修後 **333 passing / 4 pending / 0 failing**(+23 新案;`--no-parallel` 與 `--parallel` 皆同;pending 名單同修前,皆 POSIX 專屬);新測試對 HEAD 版 `chromeManager.mjs` 載入即紅(`playwright` 已不可解析,先確認後才跑,未啟動瀏覽器);變異 8/8 轉紅(M1 不經 wpw、M2 拿掉 channel、M3 `ignoreDefaultArgs:true`、M4 不轉絕對路徑、M5 拿掉 `Translate`、M6 非持久啟動、M7 headless 反轉、M8 絕對路徑亦正規化);副本建置之 dist:`require("playwright")` 0、`require("w-playwright")` 1,由 dist 正式入口經替身驗接線通過;R-PW-ONLY 盤點 0 處;錯誤密碼次數全程 0(只啟動 headless shell);`momo.e2e` 只以 `--dry-run` 確認可載入(4 案),**未跑**.
- 2026-11-12(ds-scr,@hapi/hapi 21.4.13 跟跑調適):非瀏覽器全套(11 檔:`unit-security`、`unit-audit`、`api-security`、`api-audit`、`api-security-g`、`bootRoutes`、`chromeManager`、`chromeRss`、`errClassify`、`keyAlias`、`routeFactory`)修前 **296 passing / 4 pending / 2 failing**(`api-security` R06、`api-audit` A02)→ 修後 **310 passing / 4 pending / 0 failing**(+12 新案;`--no-parallel` 與 `--parallel` 皆同);受影響三檔(`unit-security`、`api-security`、`api-audit`)重跑 5 次皆 141 passing / 3 pending;新案對 HEAD 之 src 跑 11/12 轉紅(其餘 1 案為「Hapi 放行而本套件擋下」之不變行為,前後皆綠);變異 11/11 被抓到(M1 不註冊 `onPreResponse`、M2 一律放行、M3 不記 `app.denied`、M4 只判重複 Host、M5 拿掉 `info.remote`、M6 不限 400、M7 不看 Boom、M8 覆寫已拒絕者、M9 `onRequest` 只判重複 Host、M10 `hostCheck` 關閉仍檢查、M11 白名單放寬);eslint 對改動檔 0 error;`~/.w-screenctl` 不存在(AUD-08)。未跑:`momo.e2e`(有頭視窗＋外網)。
- 2026-10-26(run02):11 個非瀏覽器測試檔(既有 6 + `unit-security` 43 + `api-security` 54 + `unit-audit` 58 + `api-audit` 34 + `api-security-g` 15)**297 passing / 4 pending**(皆 POSIX 專屬:token 檔 0600 ×2、紀錄檔 0600/0700 ×2);變異 70/70 被抓到(run01 的 29 + run02 的 41;N40 首輪存活,測試夾具強化後被抓到);L5 真 `node g.mjs` + headless Chrome + 唯讀系統級截圖 42/42;rollup 建置 + UMD smoke 通過;`npm pack --dry-run` 26 檔;外審 sol 16 條全屬實並已處理(#8、#9 部分採納).
- 2026-10-26(run01):`unit-security`(43)+`api-security`(54)+`api-security-g`(10)+既有非瀏覽器測試(97)共 202 passing / 2 pending(POSIX 權限);變異 29/29;L5 22/22;外審 sol 16 條(15 採納修正,1 條範圍外).
- 未跑:`momo.e2e`(有頭視窗+外網;已改 `auditLog:false`、`node --check` 通過).
- 測試接縫:`WScreenctl({ backend })` 可注入系統級後端替身(進階/測試用),`persistToken(file, token, { replace, fsApi })` 可注入檔案系統故障.
- token 檔:預設 `~/.w-screenctl/token-<port>`(非預設位址為 `token-<位址>-<port>`,每次啟動重生、暫存檔 rename 取代);明指之 `tokenFile` 存在則讀、不存在則新建(`link`,已存在即 EEXIST 拒絕啟動).

## 發布前檢查(給主控)

- 發布前 `dist` 判準:`grep -c SCREENCTL_TOKEN`、`grep -c audit-` ≥ 1,`grep -cE "require\([\"']playwright(-core)?[\"']\)"` 為 0、`grep -cE "require\([\"']w-playwright[\"']\)"` ≥ 1(external);目前版控內之 `dist` 皆符合(2026-12-04).
- `npm pack --dry-run`:`.npmignore` 已於 `ebd0010` 移除(依 npm 讀 `.gitignore`),2026-11-13 為 112 檔(含 `test/`、`docs/`、`sgud/`),須含 `src/security.mjs`、`src/auditLog.mjs`、`src/chromeManager.mjs`.
- 真 Chrome 之 `momo.e2e`(預設略過,`WSCREENCTL_E2E_REAL=1` 才跑):開始前錯誤密碼次數須為 0,於守門監看下執行,結束後須仍為 0(帳本 PW-05、PW-06).
- 破壞性變更(下一版發布說明須寫):套件入口移除具名匯出 `errResponse`,`require('w-screenctl')` 之回傳值即啟動函式(`.default` 不再存在);見 README〈Breaking changes〉.
- 測試/驗證腳本不得寫真實 `~/.w-screenctl`:跑完以 `ls ~/.w-screenctl` 確認不存在(AUD-08).
