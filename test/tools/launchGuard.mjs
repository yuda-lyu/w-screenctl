// 啟動與外連之守門（驗證工具；預設測試不載入）：以 `--import` 掛入各 node 行程（子行程經環境變數繼承），
// 在「真正起子行程／建連線之前」攔下下列兩類，並把每一筆子行程、連線、名稱解析各記一行 JSON：
//   1. 瀏覽器執行檔（Chrome、Edge、Chromium、Firefox 等，有頭無頭皆擋）；唯一放行者為 Playwright 受管之 headless shell。
//   2. 非本機之 TCP／UDP 連線與名稱解析（本機＝迴路位址、本機網卡位址、具名管道）。
// 放行之 headless shell 另加兩個瀏覽器參數：`--host-resolver-rules`（外部主機名一律解析不到）與 `--log-net-log`（記其自身之網路事件）。
//
// 用法（於套件根；<URL> 為本檔之 file URL，<紀錄檔> 放不入版控之暫存夾）：
//   npm test：  npm_config_node_options=--import=<URL>  LAUNCH_GUARD_LOG=<紀錄檔>  npm test
//   單檔 mocha：NODE_OPTIONS=--import=<URL>  LAUNCH_GUARD_LOG=<紀錄檔>  node node_modules/mocha/bin/mocha.js <檔>
//   彙總：      node test/tools/launchGuard.mjs --report <紀錄檔>        （有攔下者、或瀏覽器自身有非本機請求者離開碼 1）
//   守門自檢：  node test/tools/launchGuardSelftest.mjs        （只用不存在之路徑與 .invalid 主機名，不啟動瀏覽器、不外連）
//
// 限制：只攔 node 行程所起之子行程與所建之連線；瀏覽器行程自身之網路以上述兩個參數處理。

import cp from 'node:child_process'
import dgram from 'node:dgram'
import dns from 'node:dns'
import fs from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const fnLog = process.env.LAUNCH_GUARD_LOG ? path.resolve(process.env.LAUNCH_GUARD_LOG) : ''
const append = fs.appendFileSync.bind(fs) // 載入時取下：測試替換 fs 之方法時不受影響
const isMain = Boolean(process.argv[1]) && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href

function record(o) {
    const line = JSON.stringify({ pid: process.pid, ...o })
    if (fnLog) append(fnLog, `${line}\n`)
    if (o.verdict === 'block') process.stderr.write(`[launchGuard] blocked ${line}\n`)
}

// ── 子行程 ───────────────────────────────────────────

const reHeadlessShell = /^(chrome-headless-shell|headless_shell)(\.exe)?$/i
const reBrowser = /^(chrome|chromium|chromium-browser|google-chrome(-[a-z]+)?|msedge|microsoft-edge(-[a-z]+)?|msedgewebview2|firefox|brave|opera|vivaldi|iexplore|safari)(\.exe)?$/i
const reShell = /^(cmd|powershell|pwsh|sh|bash)(\.exe)?$/i
const reBrowserInLine = /(chrome|chromium|msedge|firefox)(\.exe)?["']?(\s|$)/i

const baseName = (file) => String(file).split(/[\\/]/).pop()

export function judgeSpawn(file, args = []) {
    const base = baseName(file)
    if (reHeadlessShell.test(base)) return { cls: 'headless-shell', verdict: 'allow' }
    if (reBrowser.test(base)) return { cls: 'browser', verdict: 'block' }
    if (reShell.test(base)) {
        const line = args.map(String).join(' ')
        const filterOnly = /IMAGENAME eq/i.test(line) // tasklist 之篩選字樣不是啟動
        if (!filterOnly && (reBrowserInLine.test(line) || /\bstart\b[^&|]*https?:/i.test(line))) return { cls: 'browser-via-shell', verdict: 'block' }
        return { cls: 'shell', verdict: 'allow' }
    }
    return { cls: 'other', verdict: 'allow' }
}

let netlogSeq = 0
function headlessExtraArgs() {
    const extra = ['--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1']
    if (fnLog) extra.push(`--log-net-log=${fnLog}.netlog-${process.pid}-${++netlogSeq}.json`)
    return extra
}

function checkSpawn(file, args, via) {
    const v = judgeSpawn(file, args)
    record({ kind: 'spawn', via, file: String(file), args: args.map(String), ...v })
    if (v.verdict === 'block') {
        const e = new Error(`[launchGuard] blocked browser launch: ${baseName(file)}`)
        e.code = 'E_LAUNCH_GUARD'
        throw e
    }
    return v
}

// spawn／exec／execFile／fork 皆經 ChildProcess.prototype.spawn
const origSpawn = cp.ChildProcess.prototype.spawn
cp.ChildProcess.prototype.spawn = function(options) {
    const v = checkSpawn(options.file, options.args || [], 'async')
    if (v.cls === 'headless-shell') options = { ...options, args: [...options.args, ...headlessExtraArgs()] }
    return origSpawn.call(this, options)
}

for (const name of ['spawnSync', 'execFileSync']) {
    const orig = cp[name]
    cp[name] = function(file, args, ...rest) {
        checkSpawn(file, Array.isArray(args) ? args : [], name)
        return orig.call(this, file, args, ...rest)
    }
}
const origExecSync = cp.execSync
cp.execSync = function(command, ...rest) {
    checkSpawn('cmd.exe', [String(command)], 'execSync')
    return origExecSync.call(this, command, ...rest)
}

// ── 網路 ─────────────────────────────────────────────

const ownAddresses = new Set(Object.values(os.networkInterfaces()).flat().filter(Boolean).map((i) => i.address.toLowerCase()))

export function judgeHost(host) {
    const h = String(host === undefined || host === null || host === '' ? 'localhost' : host).toLowerCase().replace(/^\[|\]$/g, '')
    if (h === 'localhost' || h === '::1' || h === '::' || h === '0.0.0.0' || /^127\./.test(h) || /^::ffff:127\./.test(h)) return { cls: 'loopback', verdict: 'allow' }
    if (ownAddresses.has(h) || h === os.hostname().toLowerCase()) return { cls: 'own-interface', verdict: 'allow' }
    return { cls: 'external', verdict: 'block' }
}

function blockedNet(host) {
    const e = new Error(`[launchGuard] blocked external network: ${host}`)
    e.code = 'E_LAUNCH_GUARD'
    return e
}

const origConnect = net.Socket.prototype.connect
net.Socket.prototype.connect = function(...args) {
    let o
    if (Array.isArray(args[0])) o = args[0][0] // net.connect 內部已正規化之形式
    else if (args[0] !== null && typeof args[0] === 'object') o = args[0]
    else if (typeof args[0] === 'string' && Number.isNaN(Number(args[0]))) o = { path: args[0] }
    else o = { port: args[0], host: typeof args[1] === 'string' ? args[1] : undefined }
    if (!o.path) {
        const v = judgeHost(o.host)
        record({ kind: 'connect', host: o.host || 'localhost', port: Number(o.port), ...v })
        // 同步拋錯：不呼叫原 connect 而回傳 socket 時，tls.connect 之後續（setServername）會因沒有 handle 而拋出無關之錯誤
        if (v.verdict === 'block') throw blockedNet(o.host)
    }
    return origConnect.apply(this, args)
}

function checkName(host, via) {
    if (net.isIP(String(host)) !== 0) return true // 位址字面值不查名稱；是否外連由連線攔截判定
    const v = judgeHost(host)
    record({ kind: 'dns', via, host: String(host), ...v })
    return v.verdict !== 'block'
}
for (const [holder, isPromise] of [[dns, false], [dns.promises, true]]) {
    for (const name of ['lookup', 'resolve', 'resolve4', 'resolve6', 'resolveAny', 'resolveCname', 'resolveMx', 'resolveTxt', 'resolveSrv', 'resolveNs']) {
        const orig = holder[name]
        if (typeof orig !== 'function') continue
        const wrapped = function(host, ...rest) {
            if (checkName(host, name)) return orig.call(this, host, ...rest)
            if (isPromise) return Promise.reject(blockedNet(host))
            const cb = rest[rest.length - 1]
            process.nextTick(cb, blockedNet(host))
        }
        for (const s of Object.getOwnPropertySymbols(orig)) wrapped[s] = orig[s]
        holder[name] = wrapped
    }
}

const origSend = dgram.Socket.prototype.send
dgram.Socket.prototype.send = function(msg, ...rest) {
    const address = rest.find((x) => typeof x === 'string')
    const v = judgeHost(address)
    record({ kind: 'udp', host: address || 'localhost', ...v })
    if (v.verdict === 'block') throw blockedNet(address)
    return origSend.call(this, msg, ...rest)
}

syncBuiltinESMExports()

if (!isMain) record({ kind: 'process', argv: process.argv.slice(1, 4) })

// ── 彙總（直接執行本檔時） ───────────────────────────

function report(fn) {
    const rows = fs.readFileSync(fn, 'utf8').split('\n').filter(Boolean).map((x) => JSON.parse(x))
    const tally = (list, key) => {
        const m = new Map()
        for (const r of list) m.set(key(r), (m.get(key(r)) || 0) + 1)
        return Object.fromEntries([...m].sort())
    }
    const spawns = rows.filter((r) => r.kind === 'spawn')
    const nets = rows.filter((r) => r.kind === 'connect' || r.kind === 'dns' || r.kind === 'udp')
    const blocked = rows.filter((r) => r.verdict === 'block')

    // headless shell 自身之網路事件：取 net-log 內出現之網址與主機名
    const dir = path.dirname(path.resolve(fn))
    const netlogs = fs.readdirSync(dir).filter((x) => x.startsWith(`${path.basename(fn)}.netlog-`))
    const seen = new Set()
    for (const f of netlogs) {
        const text = fs.readFileSync(path.join(dir, f), 'utf8')
        const events = text.slice(Math.max(0, text.indexOf('"events"'))) // constants 區段含事件名稱表，不是事件
        for (const m of events.matchAll(/"(?:url|original_url|host)":"([^"]+)"/g)) seen.add(m[1])
    }
    const reLocal = /^(about:|data:|blob:|chrome:|devtools:)|^([a-z]+:\/\/)?(localhost|127\.0\.0\.1|\[::1\])([:/]|$)/i
    const netlogNonLocal = [...seen].filter((x) => !reLocal.test(x))

    console.log(JSON.stringify({
        processes: rows.filter((r) => r.kind === 'process').length,
        spawns: tally(spawns, (r) => `${r.verdict} ${r.cls} ${baseName(r.file).toLowerCase()}`),
        network: tally(nets, (r) => `${r.verdict} ${r.cls} ${r.kind} ${r.host}`),
        netlogFiles: netlogs.length,
        netlogEntries: seen.size,
        netlogNonLocal,
        blocked: blocked.length,
    }, null, 4))
    return blocked.length === 0 && netlogNonLocal.length === 0 ? 0 : 1
}

if (isMain && process.argv[2] === '--report') {
    process.exitCode = report(process.argv[3])
}
