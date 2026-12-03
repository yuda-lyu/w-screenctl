// launchGuard.mjs 之自檢（驗證工具；`node test/tools/launchGuardSelftest.mjs`）：採信「0 次啟動／0 次外連」之前，先確認守門抓得到已知正例。
// 只用不存在之執行檔路徑與 .invalid 主機名——守門失效時也只會得到 ENOENT／解析失敗，不會啟動瀏覽器、不會連到任何網站。
import assert from 'node:assert/strict'
import { judgeHost, judgeSpawn } from './launchGuard.mjs' // 匯入即掛上守門
import cp, { exec, execFile, execSync, spawn, spawnSync } from 'node:child_process'
import dns from 'node:dns'
import net from 'node:net'
import path from 'node:path'
import { promisify } from 'node:util'

const nowhere = path.resolve('test/_tmp/launchGuard-nonexistent')
const isGuard = (e) => Boolean(e) && e.code === 'E_LAUNCH_GUARD'
const out = []

// 分類表：[執行檔, 參數, 應然]
const T = [
    ['C:/x/chrome.exe', [], 'block'], ['C:/x/msedge.exe', ['--headless=new'], 'block'], ['/usr/bin/google-chrome-stable', [], 'block'],
    ['C:/x/chromium', [], 'block'], ['C:/x/firefox.exe', [], 'block'],
    ['C:/y/chrome-headless-shell.exe', ['--headless'], 'allow'], ['/y/headless_shell', [], 'allow'],
    ['tasklist', ['/FI', 'IMAGENAME eq chrome.exe'], 'allow'], ['cmd.exe', ['/d', '/s', '/c', '"tasklist /FI "IMAGENAME eq chrome.exe""'], 'allow'],
    ['cmd.exe', ['/c', 'start "" https://example.invalid/'], 'block'], ['cmd.exe', ['/c', '"C:\\x\\chrome.exe" --foo'], 'block'],
    ['powershell.exe', ['-Command', 'Start-Process chrome'], 'block'], ['cscript.exe', ['//nologo', 'x.wsf'], 'allow'], [process.execPath, ['g.mjs'], 'allow'],
]
for (const [f, a, want] of T) assert.equal(judgeSpawn(f, a).verdict, want, `${f} ${a.join(' ')}`)
out.push(`judgeSpawn ${T.length} 格相符`)

const H = [['127.0.0.1', 'allow'], ['127.0.0.2', 'allow'], ['localhost', 'allow'], ['::1', 'allow'], [undefined, 'allow'], ['guard-selftest.invalid', 'block'], ['203.0.113.7', 'block'], ['198.51.100.9', 'block']]
for (const [h, want] of H) assert.equal(judgeHost(h).verdict, want, String(h))
out.push(`judgeHost ${H.length} 格相符`)

// 實際攔截之接線：非同步 spawn／execFile／exec（具名匯入與預設匯出）、同步 spawnSync／execSync
const chrome = path.join(nowhere, 'chrome.exe')
assert.throws(() => spawn(chrome, []), isGuard)
assert.throws(() => cp.spawn(chrome, []), isGuard)
assert.throws(() => execFile(chrome, []), isGuard)
await assert.rejects(async () => promisify(execFile)(chrome, []), isGuard)
assert.throws(() => exec(`"${chrome}" --x`), isGuard)
assert.throws(() => spawnSync(chrome, []), isGuard)
assert.throws(() => execSync(`"${chrome}" --x`), isGuard)
out.push('瀏覽器啟動 7 種呼叫形式皆於起子行程前拋 E_LAUNCH_GUARD')

// 放行者照常運作，且 promisify(execFile) 之回傳形狀不變
const r = await promisify(execFile)(process.execPath, ['--version'], { windowsHide: true })
assert.match(r.stdout, /^v\d+/)
out.push('放行之 execFile（promisify）回傳 { stdout, stderr } 不變')

// 網路：外部主機於連線／解析前即被拒
await assert.rejects(() => new Promise((resolve, reject) => {
    const s = net.connect({ host: 'guard-selftest.invalid', port: 80 }, resolve)
    s.on('error', reject)
}), isGuard)
await assert.rejects(() => fetch('http://guard-selftest.invalid/'), (e) => isGuard(e.cause))
await assert.rejects(() => fetch('https://guard-selftest.invalid/'), (e) => isGuard(e.cause))
await assert.rejects(() => dns.promises.lookup('guard-selftest.invalid'), isGuard)
await assert.rejects(() => new Promise((resolve, reject) => dns.lookup('guard-selftest.invalid', (e) => (e ? reject(e) : resolve()))), isGuard)
out.push('外部主機：net.connect、fetch(http/https)、dns.lookup(兩式) 皆被拒')

// 迴路照常
const srv = net.createServer((c) => c.end('ok'))
await new Promise((resolve) => srv.listen(0, '127.0.0.1', resolve))
const got = await new Promise((resolve, reject) => {
    let buf = ''
    const s = net.connect(srv.address().port, '127.0.0.1')
    s.on('data', (d) => {
        buf += d
    })
    s.on('end', () => resolve(buf))
    s.on('error', reject)
})
assert.equal(got, 'ok')
srv.close()
out.push('迴路連線照常')

console.log(out.join('\n'))
console.log('1 passing')
