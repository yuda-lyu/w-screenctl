// api：g.mjs 啟動腳本之安全預設（真的以子行程啟動 node g.mjs、隱藏視窗、輸出導向 test/_tmp）
// 每條斷言之 Rxx 對應 sgud/rule/rulebook.md 之 SEC-xx 規則。
// 不送合法之桌面操作 payload；以 Joi 400／CHROME_NOT_OPEN 判斷是否通過閘門。

import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { rawRequest, rawSocket } from './tools/rawHttp.mjs'
import { waitFileLines } from './tools/fileWait.mjs'
import { guard } from './tools/respTap.mjs'

const fdTest = path.dirname(fileURLToPath(import.meta.url))
const fdRoot = path.dirname(fdTest)
const fGm = path.join(fdRoot, 'g.mjs')
const fdTmp = path.join(fdTest, '_tmp', 'api-security-g')
const fdHome = path.join(fdTmp, 'home') // 子行程之使用者目錄（HOME／USERPROFILE）指到測試夾，預設 token／紀錄檔不會寫進真實使用者目錄

const EVIL = 'https://evil.example'
const children = []

function cleanEnv(extra = {}) {
    const env = {}
    for (const [k, v] of Object.entries(process.env)) {
        if (!k.startsWith('SCREENCTL_') && k !== 'PORT' && k !== 'CHROME_USER_DATA') env[k] = v
    }
    return { ...env, ...extra }
}

// 啟動 node g.mjs（隱藏視窗、stdout／stderr 導向檔案）
function runG({ name, args = [], env = {} }) {
    const fOut = path.join(fdTmp, `${name}.out.log`)
    const fErr = path.join(fdTmp, `${name}.err.log`)
    const out = fs.openSync(fOut, 'w')
    const err = fs.openSync(fErr, 'w')
    const child = spawn(process.execPath, [fGm, ...args], {
        cwd: fdRoot,
        env: cleanEnv({ HOME: fdHome, USERPROFILE: fdHome, SCREENCTL_AUDIT_LOG_FILE: path.join(fdTmp, `${name}.audit.jsonl`), ...env }),
        windowsHide: true,
        stdio: ['ignore', out, err],
    })
    fs.closeSync(out)
    fs.closeSync(err)
    const h = {
        child,
        exited: new Promise((resolve) => child.once('exit', (code, signal) => resolve({ code, signal }))),
        stdout: () => fs.readFileSync(fOut, 'utf8'),
        stderr: () => fs.readFileSync(fErr, 'utf8'),
    }
    children.push(h)
    return h
}

// 就緒條件：子行程已在聽且 /health 回 200（啟動摘要為同步寫入檔案，故此時 stdout／stderr 之啟動輸出已齊）。
// 輪詢間隔只是重試節奏，不是「等 N 毫秒後假設已就緒」；子行程提前結束即時失敗（不空等到上限）；
// 上限（真實計時器，預設 60s，高於負載試驗下之啟動時間）只防懸置，不表達規格
async function waitUp(port, h, ms = 60000) {
    const st = { stop: false }
    const poll = (async () => {
        while (!st.stop) {
            try {
                const r = await rawRequest({ port, path: '/health' })
                if (r.status === 200) return
            }
            catch {}
            await new Promise((resolve) => setTimeout(resolve, 100))
        }
    })()
    const died = h.exited.then((x) => {
        throw new Error(`g.mjs exited before ready on ${port}: code=${x.code} signal=${x.signal}\n${h.stderr()}`)
    })
    try {
        await guard(Promise.race([poll, died]), `server on ${port} not up within ${ms}ms`, ms)
    }
    finally {
        st.stop = true
    }
}

async function stop(h) {
    if (h.child.exitCode === null && h.child.signalCode === null) h.child.kill()
    await h.exited
}

async function assertPortFree(port) {
    await assert.rejects(rawRequest({ port, path: '/health' }), (e) => e.code === 'ECONNREFUSED', `port ${port} 仍有人監聽`)
}

describe('api-security-g：node g.mjs', function() {
    this.timeout(60000)

    before(() => fs.mkdirSync(fdHome, { recursive: true }))

    after(async () => {
        for (const h of children) {
            try {
                await stop(h)
            }
            catch {}
        }
        fs.rmSync(fdTmp, { recursive: true, force: true })
    })

    it('R01/R02/R07/R09 node g.mjs（零設定）：只綁本機、自動產生 token 並寫入 token 檔、log 不含 token、evaluate 預設關', async () => {
        const port = 8751
        const fTok = path.join(fdTmp, 'g1.token')
        const h = runG({ name: 'g1', env: { PORT: String(port), SCREENCTL_TOKEN_FILE: fTok } })
        await waitUp(port, h)

        // 免 token：/health
        assert.equal((await rawRequest({ port, path: '/health' })).status, 200)
        // 無 token → 401
        assert.equal((await rawRequest({ port, path: '/chrome' })).status, 401)
        // token 檔
        const tok = fs.readFileSync(fTok, 'utf8').trim()
        assert.ok(tok.length >= 32)
        const ok = await rawRequest({ port, path: '/chrome', headers: { authorization: `Bearer ${tok}` } })
        assert.equal(ok.status, 200)
        assert.equal(ok.json.state, 'closed')
        // evaluate 預設 403
        const ev = await rawRequest({ port, method: 'POST', path: '/chrome/evaluate', body: { script: '1+1' }, headers: { authorization: `Bearer ${tok}` } })
        assert.equal(ev.status, 403)
        assert.equal(ev.json.code, 'EVALUATE_DISABLED')
        // 跨站被拒
        const cs = await rawRequest({ port, path: '/chrome', headers: { authorization: `Bearer ${tok}`, origin: EVIL } })
        assert.equal(cs.status, 403)
        // log：告知 token 檔位置與安全摘要，不含 token 全文
        const out = h.stdout()
        assert.ok(out.includes('bind=127.0.0.1'), out)
        assert.ok(out.includes(fTok), out)
        assert.ok(!out.includes(tok) && !h.stderr().includes(tok), 'log 洩漏 token')

        await stop(h)
        await assertPortFree(port)
    })

    it('R07 --evaluate 旗標開啟 /chrome/evaluate（到達 handler：chrome 未開 → CHROME_NOT_OPEN）', async () => {
        const port = 8752
        const fTok = path.join(fdTmp, 'g2.token')
        const h = runG({ name: 'g2', args: ['--evaluate'], env: { PORT: String(port), SCREENCTL_TOKEN_FILE: fTok } })
        await waitUp(port, h)
        const tok = fs.readFileSync(fTok, 'utf8').trim()
        const ev = await rawRequest({ port, method: 'POST', path: '/chrome/evaluate', body: { script: '1+1' }, headers: { authorization: `Bearer ${tok}` } })
        assert.equal(ev.status, 503)
        assert.equal(ev.json.code, 'CHROME_NOT_OPEN')
        assert.match(h.stderr() + h.stdout(), /\/chrome\/evaluate is ENABLED/)
        await stop(h)
    })

    it('R07 環境變數 SCREENCTL_ENABLE_EVALUATE=1 開啟；SCREENCTL_TOKEN 優先於 token 檔且不寫檔', async () => {
        const port = 8753
        const fTok = path.join(fdTmp, 'g3.token')
        const envTok = 'env-token-0123456789abcdef-ZZ'
        const h = runG({ name: 'g3', env: { PORT: String(port), SCREENCTL_ENABLE_EVALUATE: '1', SCREENCTL_TOKEN: envTok, SCREENCTL_TOKEN_FILE: fTok } })
        await waitUp(port, h)
        const ev = await rawRequest({ port, method: 'POST', path: '/chrome/evaluate', body: { script: '1+1' }, headers: { authorization: `Bearer ${envTok}` } })
        assert.equal(ev.json.code, 'CHROME_NOT_OPEN')
        assert.equal(fs.existsSync(fTok), false, '以環境變數給 token 時不應寫 token 檔')
        assert.ok(!h.stdout().includes(envTok))
        await stop(h)
    })

    it('R10 --allow-origin 白名單：預檢放行；其他 Origin 403', async () => {
        const port = 8754
        const h = runG({ name: 'g4', args: ['--allow-origin', 'https://dev.example'], env: { PORT: String(port), SCREENCTL_TOKEN: 'g4-token-0123456789abcdef-XX' } })
        await waitUp(port, h)
        const ok = await rawRequest({ port, method: 'OPTIONS', path: '/chrome/open', headers: { 'origin': 'https://dev.example', 'access-control-request-method': 'POST', 'access-control-request-headers': 'authorization' } })
        assert.equal(ok.headers['access-control-allow-origin'], 'https://dev.example')
        const bad = await rawRequest({ port, method: 'OPTIONS', path: '/chrome/open', headers: { 'origin': EVIL, 'access-control-request-method': 'POST' } })
        assert.equal(bad.status, 403)
        await stop(h)
    })

    it('R09 --token-file 優先於環境變數 SCREENCTL_TOKEN_FILE（旗標指的檔被建立並使用，環境變數指的檔不碰）', async () => {
        const port = 8757
        const fA = path.join(fdTmp, 'g9-flag.token')
        const fB = path.join(fdTmp, 'g9-env.token')
        const h = runG({ name: 'g9', args: ['--token-file', fA], env: { PORT: String(port), SCREENCTL_TOKEN_FILE: fB } })
        await waitUp(port, h)
        assert.ok(fs.existsSync(fA), '旗標指定之 token 檔應被建立')
        assert.equal(fs.existsSync(fB), false, '環境變數指定之 token 檔不應被碰')
        const tok = fs.readFileSync(fA, 'utf8').trim()
        assert.equal((await rawRequest({ port, path: '/chrome', headers: { authorization: `Bearer ${tok}` } })).status, 200)
        await stop(h)
    })

    it('R05/R06 --allow-origin 可重複（兩個都放行、第三個 403）、--allow-host 追加 Host 名稱（Host 檢查仍生效）', async () => {
        const port = 8758
        const tok = 'g10-token-0123456789abcdef-XX'
        const h = runG({
            name: 'g10',
            args: ['--allow-origin', 'https://a.example', '--allow-origin', 'https://b.example', '--allow-host', 'proxy.lan'],
            env: { PORT: String(port), SCREENCTL_TOKEN: tok },
        })
        await waitUp(port, h)
        const pre = (origin) => rawRequest({ port, method: 'OPTIONS', path: '/chrome/open', headers: { origin, 'access-control-request-method': 'POST' } })
        assert.equal((await pre('https://a.example')).headers['access-control-allow-origin'], 'https://a.example')
        assert.equal((await pre('https://b.example')).headers['access-control-allow-origin'], 'https://b.example')
        assert.equal((await pre('https://c.example')).status, 403)
        const get = (host) => rawRequest({ port, path: '/chrome', headers: { authorization: `Bearer ${tok}`, host } })
        assert.equal((await get(`proxy.lan:${port}`)).status, 200)
        assert.equal((await get(`127.0.0.1:${port}`)).status, 200)
        assert.equal((await get('evil.example')).status, 403)
        await stop(h)
    })

    it('R07 --evaluate 旗標優先於環境變數 SCREENCTL_ENABLE_EVALUATE=0（選項 > 環境變數）', async () => {
        const port = 8759
        const tok = 'g11-token-0123456789abcdef-XX'
        const h = runG({ name: 'g11', args: ['--evaluate'], env: { PORT: String(port), SCREENCTL_TOKEN: tok, SCREENCTL_ENABLE_EVALUATE: '0' } })
        await waitUp(port, h)
        const ev = await rawRequest({ port, method: 'POST', path: '/chrome/evaluate', body: { script: '1+1' }, headers: { authorization: `Bearer ${tok}` } })
        assert.equal(ev.json.code, 'CHROME_NOT_OPEN')
        await stop(h)
    })

    it('R08 --host 0.0.0.0 且未設 token → 退出碼 1、stderr 有拒絕與設定指引、未監聽', async () => {
        const port = 8755
        const h = runG({ name: 'g5', args: ['--host', '0.0.0.0'], env: { PORT: String(port) } })
        const { code } = await h.exited
        assert.equal(code, 1)
        const err = h.stderr()
        assert.match(err, /refusing to start/)
        assert.match(err, /SCREENCTL_TOKEN/)
        assert.ok(!/at .*\.mjs:\d+/.test(err), '設定錯誤不應印出堆疊')
        await assertPortFree(port)
    })

    it('R08 SCREENCTL_HOST=0.0.0.0 且 SCREENCTL_TOKEN 為空字串 → 同樣拒絕啟動（空 token 不等於已設 token）', async () => {
        // 不做「非迴路 + 有 token 實際綁定」之測試：會對 node.exe 觸發 Windows 防火牆對話框；該路徑由 unit-security 覆蓋
        const port = 8756
        const h = runG({ name: 'g6', env: { PORT: String(port), SCREENCTL_HOST: '0.0.0.0', SCREENCTL_TOKEN: '' } })
        assert.equal((await h.exited).code, 1)
        assert.match(h.stderr(), /refusing to start/)
        await assertPortFree(port)
    })

    it('A05 --no-system 關閉系統級端點（改用不會有副作用之 /screenshot 驗證：403 SYSTEM_DISABLED）、啟動輸出標示 DISABLED、Chrome 頁面級不受影響', async () => {
        // 注意：此測試對真實子行程送系統級請求；若旗標失效，/screenshot 只會截一張桌面圖（唯讀），不會有鍵鼠動作
        const port = 8760
        const tok = 'g12-token-0123456789abcdef-XX'
        // 環境變數 SCREENCTL_ENABLE_SYSTEM=1 與旗標 --no-system 衝突：旗標（選項）優先，系統級仍關閉
        const h = runG({ name: 'g12', args: ['--no-system'], env: { PORT: String(port), SCREENCTL_TOKEN: tok, SCREENCTL_ENABLE_SYSTEM: '1' } })
        await waitUp(port, h)
        const r = await rawRequest({ port, method: 'POST', path: '/screenshot', body: {}, headers: { authorization: `Bearer ${tok}` } })
        assert.equal(r.status, 403)
        assert.equal(r.json.code, 'SYSTEM_DISABLED')
        const c = await rawRequest({ port, method: 'POST', path: '/chrome/navigate', body: { url: 'about:blank' }, headers: { authorization: `Bearer ${tok}` } })
        assert.equal(c.json.code, 'CHROME_NOT_OPEN') // 到達 handler
        assert.match(h.stdout(), /system\(mouse\/keyboard\/screenshot\)=DISABLED/)
        await stop(h)
    })

    it('A05 環境變數 SCREENCTL_ENABLE_SYSTEM=0 關閉系統級（旗標未給）', async () => {
        const port = 8761
        const tok = 'g13-token-0123456789abcdef-XX'
        const h = runG({ name: 'g13', env: { PORT: String(port), SCREENCTL_TOKEN: tok, SCREENCTL_ENABLE_SYSTEM: '0' } })
        await waitUp(port, h)
        const r = await rawRequest({ port, method: 'POST', path: '/screenshot', body: {}, headers: { authorization: `Bearer ${tok}` } })
        assert.equal(r.json.code, 'SYSTEM_DISABLED')
        await stop(h)
    })

    it('A04 --audit-log-file 指定紀錄檔位置（優先於環境變數）；請求被記錄；啟動輸出列出紀錄路徑；紀錄不含 token', async () => {
        const port = 8762
        const tok = 'g14-token-0123456789abcdef-XX'
        const fA = path.join(fdTmp, 'g14-flag.audit.jsonl')
        const fB = path.join(fdTmp, 'g14-env.audit.jsonl')
        const h = runG({ name: 'g14', args: ['--audit-log-file', fA], env: { PORT: String(port), SCREENCTL_TOKEN: tok, SCREENCTL_AUDIT_LOG_FILE: fB } })
        await waitUp(port, h)
        assert.equal((await rawRequest({ port, path: '/chrome', headers: { authorization: `Bearer ${tok}` } })).status, 200)
        assert.equal((await rawRequest({ port, path: '/chrome' })).status, 401)
        // 紀錄由子行程於 response 事件寫入，測試端拿不到其事件：以檔案系統通知（fs.watch）為同步點，等到兩行都落檔
        await waitFileLines(fA, 2)
        const lines = fs.readFileSync(fA, 'utf8').split('\n').filter(Boolean).map((x) => JSON.parse(x))
        assert.deepEqual(lines.map((x) => [x.method, x.path, x.status, x.denied]), [['GET', '/chrome', 200, undefined], ['GET', '/chrome', 401, 'UNAUTHORIZED']])
        assert.equal(fs.existsSync(fB), false, '環境變數指定之紀錄檔不應被碰')
        assert.ok(!fs.readFileSync(fA, 'utf8').includes(tok))
        assert.ok(h.stdout().includes(fA), h.stdout())
        await stop(h)
    })

    it('A05 --no-audit-log 關閉操作紀錄：不建立紀錄檔、啟動輸出標示 OFF 並警告', async () => {
        const port = 8763
        const tok = 'g15-token-0123456789abcdef-XX'
        const f = path.join(fdTmp, 'g15.audit.jsonl')
        // 環境變數 SCREENCTL_AUDIT_LOG=1 與旗標 --no-audit-log 衝突：旗標（選項）優先，仍不寫紀錄
        const h = runG({ name: 'g15', args: ['--no-audit-log'], env: { PORT: String(port), SCREENCTL_TOKEN: tok, SCREENCTL_AUDIT_LOG: '1', SCREENCTL_AUDIT_LOG_FILE: f } })
        await waitUp(port, h)
        assert.equal((await rawRequest({ port, path: '/chrome', headers: { authorization: `Bearer ${tok}` } })).status, 200)
        // 否定斷言（不寫紀錄）：不用觀察窗。子行程是獨立行程、測試端拿不到其事件，故以「後續請求（會被記錄的被拒請求）也完整處理完畢」界定：
        // 前一請求排下的後續工作（nextTick／immediate／promise 續行）必先於後一請求之處理；此時仍無紀錄檔即判定未寫
        assert.equal((await rawRequest({ port, path: '/chrome' })).status, 401)
        assert.equal(fs.existsSync(f), false)
        assert.match(h.stdout(), /audit-log=OFF/)
        assert.match(h.stderr() + h.stdout(), /audit log is OFF/i)
        await stop(h)
    })

    it('A05 紀錄設定值不合規格 → 退出碼 1、拒絕啟動（不默默退回預設）', async () => {
        const port = 8764
        const h = runG({ name: 'g16', env: { PORT: String(port), SCREENCTL_TOKEN: 'g16-token-0123456789abcdef-XX', SCREENCTL_AUDIT_LOG_MAX_BYTES: 'many' } })
        assert.equal((await h.exited).code, 1)
        assert.match(h.stderr(), /refusing to start/)
        await assertPortFree(port)
    })

    // 請求目標不含路徑者（規則 SEC-15）：以原始 TCP 送出，node:http 用戶端不會產生這種請求列；伺服器一律以子行程起。
    // 目標之主機須與 Host 相同，不同者為 403（見 api-permissions P7）
    const NO_PATH_CASES = [
        { name: 'g17', port: 8765, label: '有設定 token、無白名單', tok: 'g17-token-0123456789abcdef-XX', host: '127.0.0.1' },
        { name: 'g18', port: 8766, label: '未設定 token（自動產生）、無白名單', tok: '', host: '127.0.0.1' },
        { name: 'g19', port: 8767, label: '有設定 token、有 Origin 與 Host 白名單', tok: 'g19-token-0123456789abcdef-XX', host: 'proxy.lan', origin: 'https://a.example', args: ['--allow-origin', 'https://a.example', '--allow-host', 'proxy.lan'] },
    ]
    for (const c of NO_PATH_CASES) {
        it(`R15/A03 請求目標不含路徑 → 400 BAD_REQUEST（各方法、有無帶 token 皆同），每次其後之正常請求照常受理，拒絕與正常請求各記一筆（${c.label}）`, async () => {
            const { port } = c
            const fTok = path.join(fdTmp, `${c.name}.token`)
            const h = runG({ name: c.name, args: c.args || [], env: { PORT: String(port), ...(c.tok ? { SCREENCTL_TOKEN: c.tok } : { SCREENCTL_TOKEN_FILE: fTok }) } })
            await waitUp(port, h)
            const tok = c.tok || fs.readFileSync(fTok, 'utf8').trim()
            const authorization = `Bearer ${tok}`
            const expected = []
            for (const method of ['GET', 'HEAD', 'POST', 'PUT', 'OPTIONS']) {
                for (const target of [`x://${c.host}`, `x://${c.host}?a=1`]) {
                    for (const withToken of [false, true]) {
                        const where = `${method} ${target} token=${withToken}`
                        const text = [
                            `${method} ${target} HTTP/1.1`,
                            `Host: ${c.host}:${port}`,
                            ...(c.origin ? [`Origin: ${c.origin}`] : []),
                            ...(withToken ? [`Authorization: ${authorization}`] : []),
                            ...(method === 'POST' || method === 'PUT' ? ['Content-Length: 0'] : []),
                            'Connection: close',
                            '',
                            '',
                        ].join('\r\n')
                        const r = await rawSocket({ port, text })
                        assert.equal(r.status, 400, where)
                        // HEAD 之回應沒有本體；其餘為本套件格式、固定訊息（不回顯請求目標）
                        assert.deepEqual(r.json, method === 'HEAD' ? null : { ok: false, error: 'bad request', code: 'BAD_REQUEST', retry: 'never' }, where)
                        const ok = await rawRequest({ port, path: '/chrome', headers: { authorization } })
                        assert.equal(ok.status, 200, `${where} 之後的正常請求`)
                        assert.equal(ok.json.state, 'closed')
                        expected.push([method, '', 400, false, 'BAD_REQUEST', 'BAD_REQUEST', '127.0.0.1', undefined])
                        expected.push(['GET', '/chrome', 200, true, undefined, undefined, '127.0.0.1', {}])
                    }
                }
            }
            // 操作紀錄：被拒絕者各記一筆（denied 為回應之 code），不含請求目標與 token
            const f = path.join(fdTmp, `${c.name}.audit.jsonl`)
            await waitFileLines(f, expected.length)
            const all = fs.readFileSync(f, 'utf8')
            const lines = all.split('\n').filter(Boolean).map((x) => JSON.parse(x))
            assert.deepEqual(lines.map((x) => [x.method, x.path, x.status, x.ok, x.code, x.denied, x.ip, x.params]), expected)
            assert.ok(!all.includes('a=1') && !all.includes(tok))
            await stop(h)
        })
    }

    it('--log-detail → 失敗之紀錄含例外原文；未給者只有摘要；回覆皆為固定文字', async () => {
        const port = 8768
        const tok = 'g20-token-0123456789abcdef-XX'
        for (const [name, args] of [['g20', []], ['g21', ['--log-detail']]]) {
            const h = runG({ name, args, env: { PORT: String(port), SCREENCTL_TOKEN: tok } })
            await waitUp(port, h)
            const r = await rawRequest({ port, method: 'POST', path: '/chrome/navigate', body: { url: 'https://example.com/' }, headers: { authorization: `Bearer ${tok}` } })
            assert.deepEqual([r.status, r.json], [503, { ok: false, error: 'chrome is not open', code: 'CHROME_NOT_OPEN', retry: 'after_recovery' }], name)
            await waitFileLines(path.join(fdTmp, `${name}.err.log`), 1)
            await stop(h)
            assert.ok(h.stderr().includes('[w-screenctl] request failed'), name)
            assert.equal(h.stderr().includes('chrome closed'), args.length > 0, name) // 例外原文
        }
    })

    it('--token-file ""、--audit-log-file "" → 退出碼 1，stderr 為固定訊息，未監聽', async () => {
        const port = 8769
        for (const [name, flag, opt] of [['g22', '--token-file', 'tokenFile'], ['g23', '--audit-log-file', 'auditLogFile']]) {
            const h = runG({ name, args: [flag, ''], env: { PORT: String(port) } })
            assert.equal((await h.exited).code, 1, flag)
            assert.equal(h.stderr().trim(), `refusing to start: invalid ${opt}: must be a non-empty string`, flag)
        }
        await assertPortFree(port)
    })

    it('R05/R06 --allow-origin ""、--allow-host "" → 視為未給，照環境變數所列者放行', async () => {
        const port = 8772
        const tok = 'g24-token-0123456789abcdef-XX'
        const h = runG({
            name: 'g24',
            args: ['--allow-origin', '', '--allow-host', ''],
            env: { PORT: String(port), SCREENCTL_TOKEN: tok, SCREENCTL_ALLOWED_ORIGINS: 'https://a.example', SCREENCTL_ALLOWED_HOSTS: 'proxy.lan' },
        })
        await waitUp(port, h)
        const ask = async (headers) => (await rawRequest({ port, path: '/chrome', headers: { authorization: `Bearer ${tok}`, ...headers } })).status
        assert.deepEqual([
            await ask({ origin: 'https://a.example' }), await ask({ origin: 'https://b.example' }),
            await ask({ host: 'proxy.lan' }), await ask({ host: 'other.lan' }),
        ], [200, 403, 200, 403])
        await stop(h)
    })

    it('R05/R06 白名單之元素無效 → 退出碼 1，stderr 指出選項名或環境變數名與位置，不含所給之值，未監聽', async () => {
        const port = 8773
        for (const [name, args, env, message] of [
            ['g25', ['--allow-origin', 'https://a.example', '--allow-origin', 'given-value'], {}, 'allowedOrigins[1]: must be an origin (scheme://host[:port]; "*" and "null" are not allowed)'],
            ['g26', [], { SCREENCTL_ALLOWED_HOSTS: 'proxy.lan,given value' }, 'SCREENCTL_ALLOWED_HOSTS[1]: must be a host name (IPv6 in brackets)'],
        ]) {
            const h = runG({ name, args, env: { PORT: String(port), ...env } })
            assert.equal((await h.exited).code, 1, name)
            assert.equal(h.stderr().trim(), `refusing to start: invalid ${message}`, name)
        }
        await assertPortFree(port)
    })

    it('請求本體之後還有不合語法之內容者,回 400 而服務照常(由 w-serv-gate 1.0.2 提供)', async () => {
        const port = 8770
        const fTok = path.join(fdTmp, 'g9.token')
        const h = runG({ name: 'g9', env: { PORT: String(port), SCREENCTL_TOKEN_FILE: fTok } })
        await waitUp(port, h)
        const tok = fs.readFileSync(fTok, 'utf8').trim()
        const head = ['POST /mouse/click HTTP/1.1', `Host: 127.0.0.1:${port}`, `Authorization: Bearer ${tok}`, 'Content-Type: application/json', 'Connection: close']
        //不送合法之操作內容: 兩種皆於進入操作前即失敗
        for (const body of ['{"x":"中文內容"', '{"x":"中文"}']) {
            for (let i = 0; i < 5; i++) {
                const r = await rawSocket({ port, text: `${[...head, `Content-Length: ${body.length}`].join('\r\n')}\r\n\r\n${body}\r\n\r\n` })
                assert.equal(r.status, 400, r.text)
            }
        }
        assert.equal((await rawRequest({ port, path: '/health' })).status, 200)
        assert.deepEqual([h.child.exitCode, h.child.signalCode], [null, null], h.stderr())
        await stop(h)
    })

    it('旗標錯誤 → 退出碼 2 並印出用法；--help → 退出碼 0', async () => {
        const bad = runG({ name: 'g7', args: ['--bogus'] })
        assert.equal((await bad.exited).code, 2)
        assert.match(bad.stderr(), /Usage: node g\.mjs/)
        const help = runG({ name: 'g8', args: ['--help'] })
        assert.equal((await help.exited).code, 0)
        assert.match(help.stdout(), /--evaluate/)
        for (const flag of ['--no-system', '--no-audit-log', '--audit-log-file', '--log-detail']) assert.ok(help.stdout().includes(flag), `--help 應列出 ${flag}`)
        assert.ok(!/--token\b/.test(help.stdout().replace(/--token-file/g, '')), '不提供 --token 旗標（避免出現在行程列表）')
    })
})
