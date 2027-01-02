// api：外掛驅動之伺服器端（連線端點、配對、授權、路由、操作紀錄）
//
// 直打真實 Hapi server；瀏覽器外掛由 Node 之 WebSocket 用戶端扮演（test/tools/pluginPeer.mjs），不啟動任何瀏覽器。
// 系統級後端為替身；紀錄檔與家目錄皆在 test/_tmp/api-plugin/。案名之 PLG-xx 對應 sgud/rule/rulebook_plugin.md。

import assert from 'node:assert/strict'
import net from 'node:net'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { rawRequest } from './tools/rawHttp.mjs'
import { makeHarness } from './tools/apiHarness.mjs'
import { PassThrough } from 'node:stream'
import { openPeer, pairPeer, allowPeer, askUpgrade, upgradeHeaders, INFO } from './tools/pluginPeer.mjs'
import { PROTOCOL, CLOSE } from '../src/plugin/core/protocol.js'
import { genNonce, genProof } from '../src/plugin/core/pairing.js'
import { resolveSecurity } from '../src/security.mjs'

const fdTmp = path.join(path.dirname(fileURLToPath(import.meta.url)), '_tmp', 'api-plugin')
const fdHome = path.join(fdTmp, 'home')
const fileAudit = path.join(fdTmp, 'audit.jsonl')

const TOKEN = 'caller-0123456789abcdef'
const CODE = 'pairing-code-0123456789'
const P = 8821
const P_OTHER = 8822
const EVIL = 'https://evil.example'

const H = makeHarness({ defaults: () => ({ port: P, token: TOKEN, pluginToken: CODE, driver: 'plugin', auditLogFile: fileAudit, backend: { getMemoryInfo: async () => null } }) })

const ask = async (method, route, body, port = P) => {
    const r = await rawRequest({ port, method, path: route, body, headers: { authorization: `Bearer ${TOKEN}` } })
    return { status: r.status, json: r.json }
}
const readAudit = () => (fs.existsSync(fileAudit) ? fs.readFileSync(fileAudit, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [])
const events = () => readAudit().filter((e) => e.event).map(({ event, ok, code }) => [event, ok, ...(code ? [code] : [])])
const until = async (fn, label) => {
    const t = Date.now()
    for (;;) {
        const r = await fn()
        if (r) return r
        if (Date.now() - t > 8000) throw new Error(`no result in 8 s: ${label}`)
        await new Promise((resolve) => setTimeout(resolve, 10))
    }
}
const closedNow = (text) => until(async () => {
    const { json } = await ask('GET', '/chrome')
    return json.state === 'closed' && json.lastError === text && json
}, `closed with "${text}"`)

// 扮演外掛執行指令：table[op](args) 之回傳為 value；拋出 { code, text } 者為失敗；回 undefined 者不答
const serve = (peer, table) => {
    const cmds = []
    peer.ws.on('message', (data) => {
        const m = JSON.parse(data.toString('utf8'))
        if (m.type !== 'cmd') return
        cmds.push(m)
        try {
            const value = table[m.op](m.args, m)
            if (value !== undefined) peer.send({ type: 'result', id: m.id, isOk: true, value })
        }
        catch (err) {
            if (!err.code) throw err
            peer.send({ type: 'result', id: m.id, isOk: false, ...err })
        }
    })
    return cmds
}
const fail = (code, text) => {
    throw { code, ...(text === undefined ? {} : { text }) } // eslint-disable-line no-throw-literal
}

describe('api-plugin：外掛驅動', function() {
    this.timeout(40000)

    before(() => {
        H.clearEnv()
        fs.rmSync(fdTmp, { recursive: true, force: true })
        fs.mkdirSync(fdHome, { recursive: true })
        H.useFakeHome(fdHome)
    })
    beforeEach(() => fs.rmSync(fileAudit, { force: true }))
    afterEach(() => H.stopAll())
    after(() => {
        H.restoreHome()
        H.restoreEnv()
        fs.rmSync(fdTmp, { recursive: true, force: true })
    })

    describe('連線端點 PLG-01', () => {

        it('PLG-01 直接以一般請求呼叫 /plugin → 426；列於權限表且為公開', async () => {
            const s = await H.start({})
            const r = await ask('GET', '/plugin')
            assert.deepEqual([r.status, r.json.ok, r.json.code, r.json.retry], [426, false, 'UPGRADE_REQUIRED', 'never'])
            const row = s.app.gate.table().find((t) => t.path === '/plugin')
            assert.deepEqual([row.method.toUpperCase(), row.gate], ['GET', 'public'])
        })

        it('PLG-01 驅動為 playwright（預設）者沒有此端點：一般請求與升級請求皆 404，plugin 兩項設定不讀', async () => {
            const opt = {
                token: TOKEN,
                get pluginToken() {
                    throw new Error('read')
                },
                get pluginTokenFile() {
                    throw new Error('read')
                },
            }
            assert.equal(resolveSecurity(opt, {}, { port: P, driver: 'playwright' }).plugin, undefined)
            assert.throws(() => resolveSecurity(opt, {}, { port: P, driver: 'plugin' }), /read/) // 對照：外掛驅動才讀
            process.env.SCREENCTL_PLUGIN_TOKEN = 'short' // 無效值，讀了即拒啟
            await H.start({ driver: undefined, pluginToken: 5, pluginTokenFile: '' })
            delete process.env.SCREENCTL_PLUGIN_TOKEN
            assert.equal((await ask('GET', '/plugin')).status, 404)
            const r = await askUpgrade({ port: P, headers: upgradeHeaders({ Origin: null }) })
            assert.deepEqual([r.isUpgraded, r.status], [false, 404])
            assert.deepEqual((await ask('GET', '/chrome')).json, { state: 'closed', driver: 'playwright' })
        })

        it('PLG-01 其他帶升級標頭之請求照一般請求處理', async () => {
            await H.start({})
            const h2c = await askUpgrade({ port: P, path: '/health', headers: upgradeHeaders({ 'Upgrade': 'h2c', 'Origin': null }) })
            assert.deepEqual([h2c.status, h2c.json.status], [200, 'ok'])
            for (const [p, o] of [['/other', {}], ['/plugin?x=1', {}], ['/plugin/', {}], ['/plugin', { Upgrade: 'h2c' }]]) {
                const r = await askUpgrade({ port: P, path: p, headers: upgradeHeaders({ 'Origin': null, ...o }) })
                assert.deepEqual([p, r.isUpgraded, r.status], [p, false, p === '/other' || p === '/plugin/' ? 404 : 426])
            }
            const post = await askUpgrade({ port: P, method: 'POST', headers: upgradeHeaders({ Origin: null }) })
            assert.deepEqual([post.isUpgraded, post.status], [false, 404])
        })

        it('PLG-01 Node 把全部升級請求都交來之版本（沒有 shouldUpgradeCallback）：其他路徑 404 並關閉', async () => {
            const s = await H.start({})
            const socket = new PassThrough()
            const chunks = []
            socket.on('data', (d) => chunks.push(d))
            s.listener.emit('upgrade', { method: 'GET', url: '/other', headers: { upgrade: 'websocket' }, rawHeaders: ['Upgrade', 'websocket'] }, socket, Buffer.alloc(0))
            await new Promise((resolve) => socket.once('close', resolve))
            const [head, body] = Buffer.concat(chunks).toString().split('\r\n\r\n')
            assert.deepEqual([head.split('\r\n')[0], JSON.parse(body).code], ['HTTP/1.1 404 Not Found', 'NOT_FOUND'])
        })

        it('PLG-01 Origin：恰一個且為瀏覽器外掛才可；拒絕者 403 並記錄', async () => {
            await H.start({ allowedOrigins: [EVIL] })
            const ok = 'chrome-extension://abc'
            for (const origin of [null, '', EVIL, 'null', 'http://127.0.0.1', 'xchrome-extension://a', [ok, ok], [ok, EVIL]]) {
                const r = await askUpgrade({ port: P, headers: upgradeHeaders({ Origin: origin }) })
                assert.deepEqual([origin, r.isUpgraded, r.status, r.json.code, r.json.retry], [origin, false, 403, 'FORBIDDEN_ORIGIN', 'never'])
            }
            for (const origin of [ok, 'moz-extension://0b1c']) {
                assert.deepEqual([origin, (await askUpgrade({ port: P, headers: upgradeHeaders({ Origin: origin }) })).status], [origin, 101])
            }
            await until(() => events().filter(([, isOk]) => !isOk).length >= 10, 'audit')
            assert.deepEqual(events().slice(0, 8), Array.from({ length: 8 }, () => ['plugin.upgrade', false, 'FORBIDDEN_ORIGIN']))
            assert.ok(readAudit().every((e) => e.ip === '127.0.0.1' && e.origin === undefined))
        })

        it('PLG-01 拒絕後對方不關閉連線者，由本端關閉', async () => {
            const s = await H.start({})
            const gone = new Promise((resolve) => s.listener.once('connection', (v) => v.once('close', () => resolve('closed'))))
            const c = net.connect({ port: P, host: '127.0.0.1', allowHalfOpen: true })
            c.on('error', () => {})
            c.resume()
            c.write(`GET /plugin HTTP/1.1\r\nHost: 127.0.0.1:${P}\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n`)
            const r = await Promise.race([gone, new Promise((resolve) => setTimeout(() => resolve('open'), 3000))])
            c.destroy()
            assert.equal(r, 'closed')
        })

        it('PLG-01 Host 由既有關卡判定：名稱不符、重複、沒有、格式不合者皆不升級，並由既有機制記錄', async () => {
            await H.start({})
            const bad = ['evil.example', ['127.0.0.1', '127.0.0.1'], ['127.0.0.1', 'evil.example'], null, 'a b']
            for (const host of bad) {
                const r = await askUpgrade({ port: P, headers: upgradeHeaders({ Host: host }) })
                assert.deepEqual([host, r.isUpgraded, r.status, r.json.code], [host, false, 403, 'FORBIDDEN_HOST'])
            }
            for (const host of ['127.0.0.1', `127.0.0.1:${P}`, 'localhost']) {
                assert.equal((await askUpgrade({ port: P, headers: upgradeHeaders({ Host: host }) })).status, 101, host)
            }
            const denied = readAudit().filter((e) => e.status === 403)
            assert.deepEqual(denied.map((e) => [e.path, e.ip, e.code]), bad.map(() => ['/plugin', '127.0.0.1', 'FORBIDDEN_HOST']))
        })

        it('PLG-01 判定本身失敗者 500 固定文字，不升級', async () => {
            const s = await H.start({})
            s.inject = async () => {
                throw new Error('inner detail')
            }
            const r = await askUpgrade({ port: P, headers: upgradeHeaders() })
            assert.deepEqual([r.isUpgraded, r.status, r.json], [false, 500, { ok: false, error: 'the operation failed', code: 'UNKNOWN', retry: 'never' }])
        })

        it('PLG-01 升級標頭不合者 400，且不占未配對之名額', async () => {
            await H.start({})
            for (let i = 0; i < 8; i += 1) {
                const r = await askUpgrade({ port: P, headers: upgradeHeaders({ 'Sec-WebSocket-Key': 'bad' }) })
                assert.deepEqual([r.isUpgraded, r.status], [false, 400])
            }
            const peer = await openPeer({ port: P })
            peer.ws.terminate()
        })

    })

    describe('配對 PLG-02、PLG-03', () => {

        it('PLG-03 雙方互證後完成；伺服器先證明自己；紀錄不含配對碼', async () => {
            await H.start({})
            const peer = await pairPeer(await openPeer({ port: P }), { token: CODE })
            assert.deepEqual(peer.all.map((m) => m.type), ['welcome', 'ready'])
            const { json } = await ask('GET', '/chrome')
            assert.deepEqual(json, { state: 'closed', driver: 'plugin', plugin: { connected: true, browser: 'chrome', version: INFO.version, input: 'native', evaluate: false } })
            assert.deepEqual(events(), [['plugin.pair', true]])
            assert.equal(fs.readFileSync(fileAudit, 'utf8').includes(CODE), false)
        })

        it('PLG-03 配對碼不符、以伺服器之字樣冒充、重放他次之證明：皆關閉 4002，授權前之訊息不受理', async () => {
            await H.start({})
            const cases = {
                '配對碼不符': (np, ns) => genProof(`${CODE}x`, 'plugin', np, ns),
                '伺服器之字樣': (np, ns) => genProof(CODE, 'server', np, ns),
                '他次之亂數': (np) => genProof(CODE, 'plugin', np, genNonce()),
            }
            for (const [name, toMac] of Object.entries(cases)) {
                const peer = await openPeer({ port: P })
                const nonce = genNonce()
                peer.send({ type: 'hello', protocol: PROTOCOL, nonce })
                const w = await peer.next('welcome')
                peer.send({ type: 'prove', mac: await toMac(nonce, w.nonce), info: INFO })
                assert.equal(await peer.closed, CLOSE.PAIRING, name)
                assert.equal(peer.seen('ready'), 0)
            }
            assert.deepEqual(events(), Array.from({ length: 3 }, () => ['plugin.pair', false, 'PAIRING']))
            assert.equal((await ask('GET', '/chrome')).json.plugin.connected, false)
        })

        it('PLG-02 協定版本不符 → 關閉 4001', async () => {
            await H.start({})
            const peer = await openPeer({ port: P })
            peer.send({ type: 'hello', protocol: PROTOCOL + 1, nonce: genNonce() })
            assert.equal(await peer.closed, CLOSE.PROTOCOL)
            assert.equal(peer.all.length, 0)
            assert.deepEqual(events(), [['plugin.pair', false, 'PROTOCOL']])
        })

        it('PLG-02 未配對即送其他訊息、不合格式、次序不對 → 關閉 4004，不回任何內容', async () => {
            await H.start({})
            const hello = { type: 'hello', protocol: PROTOCOL, nonce: genNonce() }
            const cases = [
                [{ type: 'grant', url: 'https://example.com/' }],
                [{ type: 'resume', grant: 'a'.repeat(32), url: '' }],
                [{ type: 'result', id: 1, isOk: true }],
                [{ type: 'prove', mac: 'a'.repeat(64), info: INFO }],
                [{ ...hello, more: 1 }],
                [{ type: 'hello', protocol: PROTOCOL }],
                ['not json'],
                ['[]'],
                [Buffer.from(JSON.stringify(hello))], // 二進位
                [hello, hello], // 一問一答：不等答覆即送第二則
            ]
            for (const list of cases) {
                const peer = await openPeer({ port: P })
                for (const m of list) peer.send(m)
                assert.equal(await peer.closed, CLOSE.BAD_MESSAGE, JSON.stringify(list))
                assert.equal(peer.seen('ready'), 0)
            }
            assert.deepEqual(events(), cases.map(() => ['plugin.pair', false, 'BAD_MESSAGE']))
        })

        it('PLG-04 配對完成前累計逾 8 KiB 即斷線：一則大訊息、未送完之片段皆同', async () => {
            await H.start({})
            const big = await openPeer({ port: P })
            big.send('x'.repeat(9000))
            assert.equal(await big.closed, 1006)
            const part = await openPeer({ port: P })
            for (let i = 0; i < 9; i += 1) part.ws.send('y'.repeat(1000), { fin: false })
            assert.equal(await part.closed, 1006)
            assert.deepEqual(events(), [['plugin.pair', false, 'TOO_LARGE'], ['plugin.pair', false, 'TOO_LARGE']])
        })

        it('PLG-04 上限為恰 8 KiB：累計 8192 位元組者照常，8193 者斷線', async () => {
            await H.start({})
            // 用戶端一格之標頭為 2（長度）+ 2（長度逾 125 者）+ 4（遮罩）位元組；以空白補足內文
            const hello = (nFrame) => JSON.stringify({ type: 'hello', protocol: PROTOCOL, nonce: genNonce() }).padEnd(nFrame - 8)
            const a = await openPeer({ port: P })
            a.send(hello(8192))
            assert.equal((await a.next('welcome')).type, 'welcome')
            const b = await openPeer({ port: P })
            b.send(hello(8192 - 5))
            await b.next('welcome')
            const pong = new Promise((resolve) => b.ws.once('pong', () => resolve('pong')))
            b.ws.ping() // 6 位元組
            assert.equal(await Promise.race([b.closed, pong]), 1006)
            a.ws.terminate()
        })

        it('PLG-04 已配對者不占未完成配對之名額：同時 6 條皆可配對', async () => {
            await H.start({})
            for (let i = 0; i < 6; i += 1) await pairPeer(await openPeer({ port: P }), { token: CODE })
            assert.deepEqual(events(), Array(6).fill(['plugin.pair', true]))
        })

        it('PLG-04 未完成配對者至多 5 條，第 6 條 503；其中一條離開即可再連；5 秒內未完成者關閉 4003', async () => {
            await H.start({})
            const t0 = performance.now()
            const peers = []
            for (let i = 0; i < 5; i += 1) peers.push(await openPeer({ port: P }))
            const r = await askUpgrade({ port: P, headers: upgradeHeaders() })
            assert.deepEqual([r.isUpgraded, r.status, r.json.code, r.json.retry], [false, 503, 'BUSY', 'after_1s'])
            assert.deepEqual(events(), [['plugin.upgrade', false, 'BUSY']])
            peers.pop().ws.terminate()
            await until(() => events().some((e) => e[2] === 'LEFT'), 'left')
            peers.push(await openPeer({ port: P }))
            assert.deepEqual(await Promise.all(peers.map((p) => p.closed)), Array(5).fill(CLOSE.TIMEOUT))
            const ms = performance.now() - t0
            assert.ok(ms >= 4900 && ms < 8000, `${ms} ms`)
            await pairPeer(await openPeer({ port: P }), { token: CODE }) // 已配對者不占名額，亦不受 5 秒限制
        })

        it('PLG-04 已配對者不受 8 KiB 之限：大結果照收', async () => {
            await H.start({})
            const peer = await allowPeer({ port: P, token: CODE })
            const data = Buffer.alloc(200000, 7).toString('base64')
            serve(peer, { screenshot: () => ({ data }) })
            const r = await ask('POST', '/chrome/screenshot')
            assert.deepEqual([r.status, r.json.image === data, r.json.format], [200, true, 'png'])
        })

    })

    describe('授權 PLG-05', () => {

        it('PLG-05 允許 → open；網址與設定隨外掛更新；紀錄只有種類', async () => {
            await H.start({})
            const peer = await allowPeer({ port: P, token: CODE, url: 'https://example.com/private?q=1' })
            assert.match(peer.grant, /^[0-9a-f]{32}$/)
            const a = (await ask('GET', '/chrome')).json
            assert.deepEqual(Object.keys(a), ['state', 'url', 'createdAt', 'driver', 'plugin'])
            assert.deepEqual([a.state, a.url, a.driver, a.plugin.connected], ['open', 'https://example.com/private?q=1', 'plugin', true])
            assert.ok(!Number.isNaN(Date.parse(a.createdAt)))
            peer.send({ type: 'url', grant: peer.grant, url: 'https://example.com/b' })
            peer.send({ type: 'url', grant: 'f'.repeat(32), url: 'https://example.com/other' }) // 不是目前之授權
            peer.send({ type: 'setting', evaluate: true })
            const b = await until(async () => {
                const { json } = await ask('GET', '/chrome')
                return json.plugin.evaluate && json
            }, 'setting')
            assert.deepEqual([b.url, b.createdAt], ['https://example.com/b', a.createdAt])
            assert.equal((await ask('GET', '/health')).json.chrome, 'open')
            assert.deepEqual(events(), [['plugin.pair', true], ['plugin.grant', true]])
            assert.equal(fs.readFileSync(fileAudit, 'utf8').includes('private'), false)
        })

        const ENDS = {
            stopped: 'control was stopped in the browser extension',
            cancelled: 'debugging was cancelled in the browser',
            closed: 'the controlled tab was closed',
            crashed: 'the controlled tab crashed',
            unsupported: 'the controlled tab went to a page that cannot be controlled',
        }
        for (const [reason, text] of Object.entries(ENDS)) {
            it(`PLG-05 外掛結束控制（${reason}）→ closed 與固定文字；執行中之操作 503 CHROME_NOT_OPEN，不再送後續步驟`, async () => {
                await H.start({})
                const peer = await allowPeer({ port: P, token: CODE })
                const cmds = serve(peer, {
                    input: () => {
                        peer.send({ type: 'end', grant: peer.grant, reason })
                        return {}
                    },
                })
                const r = await ask('POST', '/chrome/mouse/drag', { fromX: 1, fromY: 2, toX: 3, toY: 4 })
                assert.deepEqual([r.status, r.json.code, r.json.retry], [503, 'CHROME_NOT_OPEN', 'after_recovery'])
                assert.equal(cmds.length, 1)
                await closedNow(text)
                assert.deepEqual(events().at(-1), ['plugin.end', true, reason.toUpperCase()])
                const again = await ask('POST', '/chrome/mouse/click', { x: 1, y: 1 })
                assert.deepEqual([again.status, again.json.code], [503, 'CHROME_NOT_OPEN'])
                assert.equal(cmds.length, 1)
            })
        }

        it('PLG-05 另一個外掛允許 → 前一個收到 replaced 並失效；其 resume 被拒；指令只到新的一個', async () => {
            await H.start({})
            const a = await allowPeer({ port: P, token: CODE, url: 'https://example.com/a' })
            const toA = serve(a, { input: () => undefined })
            const running = ask('POST', '/chrome/mouse/click', { x: 1, y: 1 })
            await until(() => toA.length === 1, 'the command')
            const b = await allowPeer({ port: P, token: CODE, url: 'https://example.com/b' })
            const toB = serve(b, { input: () => ({}) })
            assert.deepEqual(await a.next('end'), { type: 'end', grant: a.grant, reason: 'replaced' })
            assert.deepEqual([(await running).json.code], ['CHROME_NOT_OPEN'])
            const now = (await ask('GET', '/chrome')).json
            assert.deepEqual([now.state, now.url, 'lastError' in now], ['open', 'https://example.com/b', false])
            a.send({ type: 'resume', grant: a.grant, url: '' })
            await a.next('refused')
            a.send({ type: 'end', grant: a.grant, reason: 'stopped' }) // 已失效者之訊息不影響目前之授權
            a.send({ type: 'end', grant: b.grant, reason: 'stopped' })
            assert.equal((await ask('POST', '/chrome/mouse/click', { x: 1, y: 1 })).status, 200)
            assert.deepEqual([toA.length, toB.length], [1, 1])
            assert.deepEqual(events().filter(([e]) => e !== 'plugin.pair'), [['plugin.grant', true], ['plugin.end', true, 'REPLACED'], ['plugin.grant', true]])
        })

        it('PLG-06 中斷：立即 closed，執行中與新到之操作不等待；open 回 after_1s；resume 成功即恢復，createdAt 不變，先前之指令不重送', async () => {
            await H.start({})
            const a = await allowPeer({ port: P, token: CODE, url: 'https://example.com/a' })
            const { createdAt } = (await ask('GET', '/chrome')).json
            const toA = serve(a, { input: () => undefined })
            const running = ask('POST', '/chrome/mouse/click', { x: 1, y: 1 })
            await until(() => toA.length === 1, 'the command')
            a.ws.terminate()
            assert.deepEqual([(await running).status, (await running).json.code], [503, 'CHROME_NOT_OPEN'])
            await closedNow('the browser extension is disconnected')
            const op = await ask('POST', '/chrome/mouse/click', { x: 1, y: 1 })
            assert.deepEqual([op.status, op.json.code, op.json.retry], [503, 'CHROME_NOT_OPEN', 'after_recovery'])
            const open = await ask('POST', '/chrome/open', { url: 'https://example.com/z' })
            assert.deepEqual([open.status, open.json.code, open.json.retry, open.json.error], [503, 'CHROME_NOT_OPEN', 'after_1s', 'the browser extension is disconnected'])
            const b = await pairPeer(await openPeer({ port: P }), { token: CODE })
            const toB = serve(b, { input: () => ({}) })
            b.send({ type: 'resume', grant: 'e'.repeat(32), url: '' })
            await b.next('refused')
            b.send({ type: 'resume', grant: a.grant, url: 'https://example.com/a2' })
            assert.equal((await b.next('granted')).grant, a.grant)
            const now = (await ask('GET', '/chrome')).json
            assert.deepEqual([now.state, now.url, now.createdAt, now.lastError], ['open', 'https://example.com/a2', createdAt, undefined])
            assert.equal(toB.length, 0)
            assert.equal((await ask('POST', '/chrome/mouse/click', { x: 1, y: 1 })).status, 200)
        })

        it('PLG-06 同一授權由新連線續行 → 舊連線關閉 4005', async () => {
            await H.start({})
            const a = await allowPeer({ port: P, token: CODE })
            const b = await pairPeer(await openPeer({ port: P }), { token: CODE })
            b.send({ type: 'resume', grant: a.grant, url: 'https://example.com/a' })
            await b.next('granted')
            assert.equal(await a.closed, CLOSE.SUPERSEDED)
            assert.equal((await ask('GET', '/chrome')).json.state, 'open')
        })

        it('PLG-06 伺服器重新啟動後不認得先前之代號', async () => {
            await H.start({})
            const a = await allowPeer({ port: P, token: CODE })
            await H.stopAll()
            assert.equal(await a.closed, CLOSE.STOPPING)
            await H.start({})
            const b = await pairPeer(await openPeer({ port: P }), { token: CODE })
            b.send({ type: 'resume', grant: a.grant, url: '' })
            await b.next('refused')
            assert.equal((await ask('GET', '/chrome')).json.state, 'closed')
        })

    })

    describe('開啟與結束 PLG-09', () => {

        it('PLG-09 沒有受控分頁：open 503 never 與專用文字；DELETE closed:false；GET 之 plugin 為 null', async () => {
            await H.start({})
            assert.deepEqual((await ask('GET', '/chrome')).json, { state: 'closed', driver: 'plugin', plugin: { connected: false, browser: null, version: null, input: null, evaluate: null } })
            for (const mode of [undefined, 'reuse', 'replace']) {
                const r = await ask('POST', '/chrome/open', { url: 'https://example.com/', ...(mode ? { mode } : {}) })
                assert.deepEqual([r.status, r.json.code, r.json.retry], [503, 'CHROME_NOT_OPEN', 'never'], String(mode))
                assert.match(r.json.error, /press "Allow control of this tab"$/)
            }
            assert.deepEqual((await ask('DELETE', '/chrome')).json, { ok: true, closed: false, reason: 'closed' })
        })

        it('PLG-09 有受控分頁：先取目前網址，不同才導頁；回覆同 reused:true；啟動瀏覽器用之欄位不讀', async () => {
            const fd = path.join(fdTmp, 'never')
            await H.start({})
            const peer = await allowPeer({ port: P, token: CODE, url: 'https://example.com/a' })
            let now = 'https://example.com/moved'
            const cmds = serve(peer, {
                url: () => ({ url: now }),
                navigate: ({ url }) => {
                    now = `${url}#done`
                    return { url: now }
                },
            })
            const same = await ask('POST', '/chrome/open', { url: 'https://example.com/moved' })
            assert.deepEqual(same.json, { ok: true, state: 'open', url: 'https://example.com/moved', reused: true, gotoOk: true, gotoError: null })
            assert.deepEqual(cmds.map((c) => c.op), ['url'])
            const other = await ask('POST', '/chrome/open', { url: 'https://example.com/n', userData: fd, window: { width: 300, height: 300 }, viewport: { width: 300, height: 300 }, opt: { headless: false } })
            assert.deepEqual(other.json, { ok: true, state: 'open', url: 'https://example.com/n#done', reused: true, gotoOk: true, gotoError: null })
            assert.deepEqual(cmds.map((c) => c.op), ['url', 'url', 'navigate'])
            assert.equal(fs.existsSync(fd), false)
            assert.deepEqual((await ask('POST', '/chrome/open', {})).json.url, now)
        })

        it('PLG-09 導頁失敗不算開啟失敗：gotoOk:false 與固定文字', async () => {
            await H.start({})
            const peer = await allowPeer({ port: P, token: CODE, url: 'https://example.com/a' })
            let how = []
            serve(peer, { url: () => ({ url: 'https://example.com/a' }), navigate: () => fail(...how) })
            for (const [code, text, want] of [
                ['NET', 'net::ERR_NAME_NOT_RESOLVED', 'navigation failed: net::ERR_NAME_NOT_RESOLVED'],
                ['NET', 'https://leak.example/?q=1', 'the operation failed'],
                ['BAD_URL', undefined, 'the browser extension does not open this kind of address'],
                ['UNSAVED', 'LEAK', 'the page has unsaved changes made before control was allowed; it was not left'],
                ['TIMEOUT', undefined, 'the operation timed out'],
            ]) {
                how = [code, text]
                const { json } = await ask('POST', '/chrome/open', { url: 'https://example.com/n' })
                assert.deepEqual([json.ok, json.reused, json.gotoOk, json.gotoError], [true, true, false, want], code)
            }
            assert.equal((await ask('GET', '/chrome')).json.state, 'open')
        })

        it('PLG-09 replace：新代號先告知外掛，成功後才換授權並導頁；失敗者原授權不變', async () => {
            await H.start({})
            const peer = await allowPeer({ port: P, token: CODE, url: 'https://example.com/a' })
            const before = (await ask('GET', '/chrome')).json
            let isFail = true
            const cmds = serve(peer, {
                replace: () => (isFail ? fail('FAILED') : { url: 'about:blank' }),
                navigate: ({ url }) => ({ url }),
                input: () => ({}),
            })
            const bad = await ask('POST', '/chrome/open', { url: 'https://example.com/n', mode: 'replace' })
            assert.deepEqual([bad.status, bad.json.code, bad.json.error], [500, 'UNKNOWN', 'the operation failed'])
            assert.deepEqual((await ask('GET', '/chrome')).json, before)
            isFail = false
            const ok = await ask('POST', '/chrome/open', { url: 'https://example.com/n', mode: 'replace' })
            assert.deepEqual(ok.json, { ok: true, state: 'open', url: 'https://example.com/n', reused: false, gotoOk: true, gotoError: null })
            const [, second, nav] = cmds
            assert.deepEqual([second.grant, nav.op, nav.grant], [peer.grant, 'navigate', second.args.next])
            assert.notEqual(second.args.next, peer.grant)
            await ask('POST', '/chrome/mouse/click', { x: 1, y: 1 })
            assert.equal(cmds.at(-1).grant, second.args.next)
            const blank = await ask('POST', '/chrome/open', { mode: 'replace' })
            assert.deepEqual([blank.json.url, blank.json.reused], ['about:blank', false])
        })

        it('PLG-09 DELETE：請外掛結束控制 → closed:true、不留 lastError；中斷期間者 closed:false 並使續行被拒', async () => {
            await H.start({})
            const a = await allowPeer({ port: P, token: CODE })
            const cmds = serve(a, { close: () => ({}) })
            assert.deepEqual((await ask('DELETE', '/chrome')).json, { ok: true, closed: true })
            assert.deepEqual(cmds.map((c) => c.op), ['close'])
            assert.equal((await ask('GET', '/chrome')).json.lastError, undefined)
            const b = await allowPeer({ port: P, token: CODE })
            b.ws.terminate()
            await closedNow('the browser extension is disconnected')
            assert.deepEqual((await ask('DELETE', '/chrome')).json, { ok: true, closed: false, reason: 'closed' })
            assert.equal((await ask('GET', '/chrome')).json.lastError, 'the browser extension is disconnected')
            assert.equal((await ask('POST', '/chrome/open', {})).json.retry, 'never')
            const c = await pairPeer(await openPeer({ port: P }), { token: CODE })
            c.send({ type: 'resume', grant: b.grant, url: '' })
            await c.next('refused')
        })

        it('PLG-09 停止（含直接呼叫 server.stop()）：先告知外掛 stopping，再關閉連線 4006', async () => {
            const s = await H.start({})
            const a = await allowPeer({ port: P, token: CODE })
            const waiting = await openPeer({ port: P })
            await H.stop(s)
            assert.deepEqual(await a.next('end'), { type: 'end', grant: a.grant, reason: 'stopping' })
            assert.deepEqual([await a.closed, await waiting.closed], [CLOSE.STOPPING, CLOSE.STOPPING])
        })

    })

    describe('頁面操作 PLG-07', () => {

        const mouse = (type, x, y, button, buttons, clickCount) => ({ kind: 'mouse', type, x, y, button, buttons, clickCount, modifiers: 0 })

        it('PLG-07 滑鼠四條路由所送之事件與 Playwright 之次序相同；滑鼠位置跨指令保留', async () => {
            await H.start({})
            const peer = await allowPeer({ port: P, token: CODE })
            const cmds = serve(peer, { input: () => ({}) })
            const sent = async (route, body) => {
                cmds.length = 0
                assert.deepEqual(await ask('POST', route, body), { status: 200, json: { ok: true } })
                return cmds.flatMap((c) => c.args.events)
            }
            assert.deepEqual(await sent('/chrome/mouse/click', { x: 5, y: 6, button: 3 }), [mouse('move', 5, 6, 'none', 0, 0), mouse('down', 5, 6, 'right', 2, 1), mouse('up', 5, 6, 'right', 0, 1)])
            assert.deepEqual(await sent('/chrome/mouse/click', { x: 5, y: 6, button: 2 }), [mouse('move', 5, 6, 'none', 0, 0), mouse('down', 5, 6, 'middle', 4, 1), mouse('up', 5, 6, 'middle', 0, 1)])
            assert.deepEqual(await sent('/chrome/mouse/dblclick', { x: 7, y: 8 }), [mouse('move', 7, 8, 'none', 0, 0), ...[1, 2].flatMap((n) => [mouse('down', 7, 8, 'left', 1, n), mouse('up', 7, 8, 'left', 0, n)])])
            assert.deepEqual(await sent('/chrome/mouse/drag', { fromX: 1, fromY: 2, toX: 3, toY: 4 }), [mouse('move', 1, 2, 'none', 0, 0), mouse('down', 1, 2, 'left', 1, 1), mouse('move', 3, 4, 'left', 1, 0), mouse('up', 3, 4, 'left', 0, 1)])
            for (const [direction, dx, dy] of [['up', 0, -300], ['down', 0, 300], ['left', -300, 0], ['right', 300, 0]]) {
                assert.deepEqual(await sent('/chrome/mouse/scroll', { x: 9, y: 9, direction, amount: 3 }), [mouse('move', 9, 9, 'none', 0, 0), { kind: 'wheel', x: 9, y: 9, dx, dy, modifiers: 0 }])
            }
        })

        it('PLG-07 按鍵與打字：組合鍵之修飾鍵遮罩、表外文字直接送入、長文字分段', async () => {
            await H.start({})
            const peer = await allowPeer({ port: P, token: CODE })
            const cmds = serve(peer, { input: () => ({}) })
            await ask('POST', '/chrome/keyboard/key', { keys: 'Control+Shift+a' })
            assert.deepEqual(cmds[0].args.events.map((e) => [e.type, e.key, e.code, e.modifiers, e.text]), [
                ['down', 'Control', 'ControlLeft', 2, ''],
                ['down', 'Shift', 'ShiftLeft', 10, ''],
                ['down', 'a', 'KeyA', 10, ''],
                ['up', 'a', 'KeyA', 10, ''],
                ['up', 'Shift', 'ShiftLeft', 2, ''],
                ['up', 'Control', 'ControlLeft', 0, ''],
            ])
            cmds.length = 0
            await ask('POST', '/chrome/keyboard/type', { text: 'aB中😀\n' })
            assert.deepEqual(cmds[0].args.events.map((e) => [e.kind, e.type, e.text]), [
                ['key', 'down', 'a'], ['key', 'up', ''], ['key', 'down', 'B'], ['key', 'up', ''], ['text', undefined, '中'], ['text', undefined, '😀'], ['key', 'down', '\r'], ['key', 'up', ''],
            ])
            cmds.length = 0
            await ask('POST', '/chrome/keyboard/type', { text: 'x'.repeat(120) })
            assert.deepEqual(cmds.map((c) => c.args.events.length), [100, 100, 40])
            assert.ok(cmds.every((c) => c.ms > 10000 && c.ms <= 13600), '每段帶剩餘時限')
        })

        it('PLG-07 不認得之鍵名 → 400 VALIDATION，一個按下之事件都不送', async () => {
            await H.start({})
            const peer = await allowPeer({ port: P, token: CODE })
            const cmds = serve(peer, { input: () => ({}) })
            const r = await ask('POST', '/chrome/keyboard/key', { keys: 'Control+Nope' })
            assert.deepEqual([r.status, r.json.code, r.json.error], [400, 'VALIDATION', '"keys" has an unknown key name'])
            assert.deepEqual(cmds.flatMap((c) => c.args.events).filter((e) => e.type === 'down'), [])
        })

        it('PLG-07 導頁、截圖：回覆之形狀同 Playwright 驅動；失敗轉為固定文字，外掛所附之文字不送出', async () => {
            await H.start({})
            const peer = await allowPeer({ port: P, token: CODE })
            let how = null
            const run = (value) => () => (how ? fail(...how) : value)
            serve(peer, { navigate: run({ url: 'https://example.com/b' }), screenshot: run({ data: 'QUJD' }), input: run({}) })
            assert.deepEqual((await ask('POST', '/chrome/navigate', { url: 'https://example.com/' })).json, { ok: true, url: 'https://example.com/b' })
            assert.equal((await ask('GET', '/chrome')).json.url, 'https://example.com/b')
            assert.deepEqual((await ask('POST', '/chrome/screenshot')).json, { ok: true, image: 'QUJD', format: 'png' })
            for (const [code, status, want, error] of [
                ['NO_GRANT', 503, 'CHROME_NOT_OPEN', 'chrome is not open'],
                ['BAD_COMMAND', 500, 'UNKNOWN', 'the operation failed'],
                ['BAD_URL', 500, 'UNKNOWN', 'the browser extension does not open this kind of address'],
                ['NET', 500, 'UNKNOWN', 'the operation failed'],
                ['UNSAVED', 500, 'UNKNOWN', 'the page has unsaved changes made before control was allowed; it was not left'],
                ['DIALOG', 500, 'UNKNOWN', 'a dialog opened by the user is waiting for an answer in the controlled tab'],
                ['GONE', 503, 'CHROME_NOT_OPEN', 'chrome is not open'],
                ['TOO_LARGE', 500, 'UNKNOWN', 'the result is too large'],
                ['TIMEOUT', 504, 'TIMEOUT', 'the operation timed out'],
                ['UNREACHABLE', 500, 'UNKNOWN', 'this position is inside an embedded frame that cannot be operated'],
                ['FAILED', 500, 'UNKNOWN', 'the operation failed'],
                ['SCRIPT', 500, 'UNKNOWN', 'the operation failed'], // 只有 evaluate 之腳本錯誤才以原文回覆
            ]) {
                how = [code, 'LEAK https://leak.example/']
                for (const [route, body] of [['/chrome/navigate', { url: 'https://example.com/' }], ['/chrome/screenshot', undefined], ['/chrome/mouse/click', { x: 1, y: 1 }]]) {
                    const r = await ask('POST', route, body)
                    assert.deepEqual([r.status, r.json.code, r.json.error], [status, want, error], `${code} ${route}`)
                }
            }
            assert.equal(fs.readFileSync(fileAudit, 'utf8').includes('LEAK'), false)
        })

        it('PLG-07 外掛所回之內容不合 → 固定失敗；不認得之代碼、欄位不合之結果 → 關閉連線', async () => {
            await H.start({})
            const peer = await allowPeer({ port: P, token: CODE })
            let value = {}
            serve(peer, { screenshot: () => value, navigate: () => value })
            for (const v of [{}, { data: 5, url: 5 }, 'x', null, 7]) {
                value = v
                assert.deepEqual([(await ask('POST', '/chrome/screenshot')).json.error, (await ask('POST', '/chrome/navigate', { url: 'https://example.com/' })).json.error], ['the operation failed', 'the operation failed'])
            }
            peer.send({ type: 'result', id: 1, isOk: false, code: 'NOPE' })
            assert.equal(await peer.closed, CLOSE.BAD_MESSAGE)
            await closedNow('the browser extension is disconnected')
        })

    })

    describe('執行程式碼 PLG-08', () => {

        it('PLG-08 伺服器未開 → 403，不送到外掛；外掛未開 → 403 與另一句說明', async () => {
            const s = await H.start({})
            const a = await allowPeer({ port: P, token: CODE })
            const toA = serve(a, {})
            const off = await ask('POST', '/chrome/evaluate', { script: '1' })
            assert.deepEqual([off.status, off.json.code], [403, 'EVALUATE_DISABLED'])
            assert.match(off.json.error, /option "enableEvaluate"/)
            assert.equal(toA.length, 0)
            await H.stop(s)
            await H.start({ enableEvaluate: true })
            const b = await allowPeer({ port: P, token: CODE })
            serve(b, { evaluate: () => fail('EVALUATE_OFF') })
            const r = await ask('POST', '/chrome/evaluate', { script: '1' })
            assert.deepEqual([r.status, r.json.code, r.json.retry], [403, 'EVALUATE_DISABLED', 'never'])
            assert.equal(r.json.error, 'forbidden: the user must tick "Allow running code" in the browser extension')
        })

        it('PLG-08 腳本自己之錯誤以原文回覆並加相同之前綴；其餘失敗不以原文', async () => {
            await H.start({ enableEvaluate: true })
            const peer = await allowPeer({ port: P, token: CODE })
            let how = null
            serve(peer, { evaluate: ({ script }) => (how ? fail(...how) : { value: script }) })
            assert.deepEqual((await ask('POST', '/chrome/evaluate', { script: 'x+1' })).json, { ok: true, result: 'x+1' })
            how = ['SCRIPT', 'Error: boom\n    at <anonymous>:1:7']
            assert.deepEqual(await ask('POST', '/chrome/evaluate', { script: '1' }), { status: 500, json: { ok: false, error: 'page.evaluate: Error: boom\n    at <anonymous>:1:7', code: 'UNKNOWN', retry: 'never' } })
            for (const [code, status, error] of [['GONE', 503, 'chrome is not open'], ['TOO_LARGE', 500, 'the result is too large'], ['FAILED', 500, 'the operation failed'], ['DIALOG', 500, 'a dialog opened by the user is waiting for an answer in the controlled tab']]) {
                how = [code, 'LEAK']
                const r = await ask('POST', '/chrome/evaluate', { script: '1' })
                assert.deepEqual([r.status, r.json.error], [status, error], code)
            }
        })

        it('PLG-08 逾時之文字與 Playwright 驅動相同；晚到之結果丟棄，其後之指令不受影響', async () => {
            await H.start({ enableEvaluate: true })
            const peer = await allowPeer({ port: P, token: CODE })
            const cmds = serve(peer, { evaluate: ({ script }) => (script === 'slow' ? undefined : { value: script }) })
            const r = await ask('POST', '/chrome/evaluate', { script: 'slow' })
            assert.deepEqual([r.status, r.json.code, r.json.error], [504, 'TIMEOUT', 'evaluate timeout[5000ms]'])
            peer.send({ type: 'result', id: cmds[0].id, isOk: true, value: { value: 'late' } })
            peer.send({ type: 'result', id: cmds[0].id, isOk: true, value: { value: 'late again' } })
            assert.equal((await ask('POST', '/chrome/evaluate', { script: 'next' })).json.result, 'next')
        })

    })

    describe('設定 PLG-10', () => {

        const refuses = (opt, re) => assert.rejects(H.start(opt), (err) => err.code === 'SCREENCTL_CONFIG' && re.test(err.message) && !err.message.includes(CODE))

        it('PLG-10 driver 無效、配對碼格式不合、與 token 相同、配對碼檔無效或空白 → 拒絕啟動', async () => {
            for (const driver of ['x', 'Plugin', 5, true, {}, []]) await refuses({ driver }, /invalid driver: must be "playwright" or "plugin"/)
            process.env.SCREENCTL_DRIVER = 'nope'
            await refuses({ driver: undefined }, /invalid SCREENCTL_DRIVER/)
            delete process.env.SCREENCTL_DRIVER
            await refuses({ pluginToken: 'short' }, /plugin token \(option pluginToken\) must be 16-256/)
            await refuses({ pluginToken: TOKEN }, /pluginToken must not be the same as token/)
            await refuses({ pluginToken: undefined, pluginTokenFile: '' }, /pluginTokenFile/)
            const empty = path.join(fdTmp, 'empty-code')
            fs.writeFileSync(empty, ' \n')
            await refuses({ pluginToken: undefined, pluginTokenFile: empty }, /plugin token file ".*empty-code" is empty/)
            const bad = path.join(fdTmp, 'bad-code')
            fs.writeFileSync(bad, 'short')
            await refuses({ pluginToken: undefined, pluginTokenFile: bad }, /plugin token \(file .*bad-code\) must be 16-256/)
            await refuses({ pluginToken: undefined, pluginTokenFile: undefined, host: '0.0.0.0' }, /plugin token must be provided on a non-loopback address \(option "pluginToken", env SCREENCTL_PLUGIN_TOKEN, or an existing file via option "pluginTokenFile" \/ env SCREENCTL_PLUGIN_TOKEN_FILE\)/)
        })

        it('PLG-10 產生之配對碼寫不出 → 停止並拒絕啟動，說明可改之選項；不印出配對碼', async () => {
            const blocker = path.join(fdTmp, 'not-a-folder')
            fs.writeFileSync(blocker, 'x')
            const opt = { pluginToken: undefined, pluginTokenFile: path.join(blocker, 'code') }
            await refuses(opt, /^refusing to start: cannot write generated plugin token to ".*code": .+ Set option "pluginTokenFile" \/ env SCREENCTL_PLUGIN_TOKEN_FILE to a writable path, or provide a plugin token\.$/)
            await H.start({}) // 該埠已放開
        })

        it('PLG-10 啟動期間配對碼檔已由別的行程建立 → 拒絕啟動並說明，不覆寫該檔', async () => {
            const file = path.join(fdTmp, 'raced-code')
            const refused = refuses({ pluginToken: undefined, pluginTokenFile: file }, /created by another process while this one was starting \(give each instance its own pluginTokenFile, or restart to read it\)/)
            fs.writeFileSync(file, 'x'.repeat(20)) // 設定已讀完（當時沒有此檔），伺服器尚未啟動完成
            await refused
            assert.equal(fs.readFileSync(file, 'utf8'), 'x'.repeat(20))
        })

        it('PLG-10 未給配對碼 → 產生並寫入預設檔，重新啟動沿用同一份；輸出只有檔案位置；不讀 fdUserData、不建立資料夾', async () => {
            const file = path.join(fdHome, '.w-screenctl', `plugin-token-${P_OTHER}`)
            const fd = path.join(fdTmp, 'user-data')
            process.env.CHROME_USER_DATA = fd
            const opt = { port: P_OTHER, pluginToken: undefined, fdUserData: '' } // 無效之 fdUserData：不讀即不拒啟
            const first = await H.captureConsole(() => H.start(opt))
            const code = fs.readFileSync(file, 'utf8').trim()
            assert.match(code, /^[\w-]{43}$/)
            assert.ok(first.out.includes(file) && !first.out.includes(code))
            assert.equal(first.r.app.screenctl.pluginTokenFile, file)
            await pairPeer(await openPeer({ port: P_OTHER }), { token: code })
            await H.stopAll()
            const second = await H.captureConsole(() => H.start(opt))
            assert.equal(fs.readFileSync(file, 'utf8').trim(), code)
            assert.ok(!second.out.includes(code))
            await pairPeer(await openPeer({ port: P_OTHER }), { token: code })
            delete process.env.CHROME_USER_DATA
            assert.equal(fs.existsSync(fd), false)
        })

        it('PLG-10 明指之配對碼檔：存在即讀取（含 BOM），不存在即產生；環境變數為後備', async () => {
            const file = path.join(fdTmp, 'given-code')
            fs.writeFileSync(file, `\uFEFF${CODE}-from-file\r\n`)
            process.env.SCREENCTL_PLUGIN_TOKEN_FILE = file
            process.env.SCREENCTL_DRIVER = 'plugin'
            await H.start({ driver: undefined, pluginToken: undefined })
            await pairPeer(await openPeer({ port: P }), { token: `${CODE}-from-file` })
            await H.stopAll()
            process.env.SCREENCTL_PLUGIN_TOKEN = `${CODE}-from-env`
            await H.start({ driver: undefined, pluginToken: undefined })
            await pairPeer(await openPeer({ port: P }), { token: `${CODE}-from-env` })
            await H.stopAll()
            for (const k of ['SCREENCTL_PLUGIN_TOKEN_FILE', 'SCREENCTL_DRIVER', 'SCREENCTL_PLUGIN_TOKEN']) delete process.env[k]
            const fresh = path.join(fdTmp, 'fresh', 'code')
            await H.start({ pluginToken: undefined, pluginTokenFile: fresh })
            await pairPeer(await openPeer({ port: P }), { token: fs.readFileSync(fresh, 'utf8').trim() })
        })

        it('PLG-10 給了 opt.chromeManager 替身者以替身為準：不建立連線端點', async () => {
            const standIn = { isOpen: () => false, snapshot: () => ({ state: 'closed', mine: true }), withPage: async () => {}, open: async () => ({}), close: async () => ({}), shutdown: async () => {} }
            await H.start({ chromeManager: standIn, pluginToken: 'x' })
            assert.deepEqual((await ask('GET', '/chrome')).json, { state: 'closed', mine: true })
            assert.equal((await askUpgrade({ port: P, headers: upgradeHeaders({ Origin: null }) })).status, 404)
        })

    })

})
