// 啟動腳本：給本機開發、AI agent、systemd / Windows 工作排程等 service 用
// 直接 `node g.mjs` 即啟動：只綁 127.0.0.1、port 7000（可由 env PORT 覆寫）、須 Bearer token
// token 未給時自動產生並寫入 ~/.w-screenctl/token-<port>（啟動輸出會告知位置，不印出 token 全文）
// 其餘設定見 README「安全預設」；旗標只是 WScreenctl 選項之捷徑，沒有 --token（避免 token 出現在行程列表與 shell 歷史）
import { parseArgs } from 'node:util'
import WScreenctl from './src/WScreenctl.mjs'
import exportPlugin from './src/exportPlugin.mjs'


const USAGE = `Usage: node g.mjs [options]
       node g.mjs --export-plugin <folder> --browser <name> [--server <url>]

  --host <addr>           listen address (default 127.0.0.1; env SCREENCTL_HOST). A non-loopback address requires a token.
  --token-file <path>     read the token from this file; if it does not exist it is generated and written there (env SCREENCTL_TOKEN_FILE)
  --evaluate              enable POST /chrome/evaluate (arbitrary JS in the page; default off; env SCREENCTL_ENABLE_EVALUATE=1)
  --allow-origin <origin> allow cross-origin calls from this origin, repeatable (env SCREENCTL_ALLOWED_ORIGINS, comma separated)
  --allow-host <name>     extra accepted Host header name, repeatable (env SCREENCTL_ALLOWED_HOSTS, comma separated)
  --no-system             disable the system-level endpoints (/screenshot, /mouse/*, /keyboard/*): 403 SYSTEM_DISABLED; Chrome-only use (env SCREENCTL_ENABLE_SYSTEM=0)
  --no-audit-log          do not write the audit log (default: every control action and rejected request is recorded; env SCREENCTL_AUDIT_LOG=0)
  --audit-log-file <path> audit log location (default ~/.w-screenctl/audit-<port>.jsonl; env SCREENCTL_AUDIT_LOG_FILE; size/rotation: SCREENCTL_AUDIT_LOG_MAX_BYTES, SCREENCTL_AUDIT_LOG_KEEP)
  --driver <name>         playwright (default): this service starts Chrome; plugin: /chrome/* works in the browser tab the user allows through the extension (env SCREENCTL_DRIVER)
  --plugin-token-file <path> read the pairing code of the extension from this file; if it does not exist it is generated and written there (default ~/.w-screenctl/plugin-token-<port>; env SCREENCTL_PLUGIN_TOKEN_FILE)
  --log-detail            print the original error of failed operations to the console (may contain URLs, page text and typed text, including passwords; default off)
  -h, --help              show this help

  --export-plugin <folder> write the browser extension into this folder and exit (the server is not started)
  --browser <name>        with --export-plugin: chrome or edge
  --server <url>          with --export-plugin: server address filled in beforehand, e.g. http://127.0.0.1:7000

Token: env SCREENCTL_TOKEN, or a token file, or generated at startup (loopback only). Port: env PORT (default 7000; a given but invalid value refuses to start).`

let values
try {
    ({ values } = parseArgs({
        options: {
            'host': { type: 'string' },
            'token-file': { type: 'string' },
            'evaluate': { type: 'boolean' },
            'allow-origin': { type: 'string', multiple: true },
            'allow-host': { type: 'string', multiple: true },
            'no-system': { type: 'boolean' },
            'no-audit-log': { type: 'boolean' },
            'audit-log-file': { type: 'string' },
            'driver': { type: 'string' },
            'plugin-token-file': { type: 'string' },
            'log-detail': { type: 'boolean' },
            'export-plugin': { type: 'string' },
            'browser': { type: 'string' },
            'server': { type: 'string' },
            'help': { type: 'boolean', short: 'h' },
        },
        strict: true,
    }))
}
catch (err) {
    console.error(err.message)
    console.error(USAGE)
    process.exit(2)
}

if (values.help) {
    console.log(USAGE)
    process.exit(0)
}

// 匯出外掛之資料夾：做完即結束，不啟動伺服器
if (values['export-plugin'] !== undefined) {
    const r = await exportPlugin(values['export-plugin'], { browser: values.browser, server: values.server })
    if (r.error) console.error(r.error)
    else console.log(`extension folder: ${r.success}`)
    process.exit(r.error ? 1 : 0)
}
if (values.browser !== undefined || values.server !== undefined) {
    console.error('--browser and --server are only used with --export-plugin')
    console.error(USAGE)
    process.exit(2)
}

const opt = {}
if (values.host) opt.host = values.host
if (values['token-file'] !== undefined) opt.tokenFile = values['token-file']
if (values.evaluate) opt.enableEvaluate = true
if (values['allow-origin']) opt.allowedOrigins = values['allow-origin']
if (values['allow-host']) opt.allowedHosts = values['allow-host']
if (values['no-system']) opt.enableSystem = false
if (values['no-audit-log']) opt.auditLog = false
if (values['audit-log-file'] !== undefined) opt.auditLogFile = values['audit-log-file']
if (values['log-detail']) opt.logDetail = true
if (values.driver !== undefined) opt.driver = values.driver
if (values['plugin-token-file'] !== undefined) opt.pluginTokenFile = values['plugin-token-file']

WScreenctl(opt).catch((err) => {
    // 設定有誤／不安全而拒絕啟動：只印訊息，不印堆疊
    if (err && err.code === 'SCREENCTL_CONFIG') console.error(err.message)
    else console.error(err)
    process.exit(1)
})
