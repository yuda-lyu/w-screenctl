// api：20 條路由之權限（帳本 GATE-01、GATE-02；SEC-02～07、SEC-14、SEC-15）
//
// 直打真實 Hapi server（真 port、真 HTTP）；系統後端與 Chrome 管理器一律為替身，不操作桌面、不起瀏覽器。
// 權限表寫死於本檔：新增、刪除路由或改變宣告者，須同時改這裡。
// 同步：伺服器端之 response 事件（test/tools/respTap.mjs），操作紀錄此時已同步寫入。埠：8801、8802。

import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import Hapi from '@hapi/hapi'
import { buildAuditEntry } from '../src/auditLog.mjs'
import { resolveSecurity } from '../src/security.mjs'
import { makeHarness } from './tools/apiHarness.mjs'
import { OPS, genStubs } from './tools/opStubs.mjs'
import { rawSocket } from './tools/rawHttp.mjs'
import { tapResponses } from './tools/respTap.mjs'

const fdTest = path.dirname(fileURLToPath(import.meta.url))
const fdTmp = path.join(fdTest, '_tmp', 'api-permissions')

const TOKEN = 'permissions-token-0123456789abcdef'
const WRONG = 'permissions-token-0123456789abcdeX'
const EVIL = 'https://evil.example'
const PORT = 8801
const PORT2 = 8802

const auth = (t = TOKEN) => ({ authorization: `Bearer ${t}` })
const fail = (code, error) => ({ ok: false, error, code, retry: 'never' })
const UNAUTHORIZED = fail('UNAUTHORIZED', 'unauthorized')
const BAD_REQUEST = fail('BAD_REQUEST', 'bad request')
const FORBIDDEN_HOST = fail('FORBIDDEN_HOST', 'forbidden host')
const FORBIDDEN_ORIGIN = fail('FORBIDDEN_ORIGIN', 'forbidden origin')
const EVALUATE_DISABLED = fail('EVALUATE_DISABLED', 'forbidden: /chrome/evaluate is disabled; enable it with option "enableEvaluate", env SCREENCTL_ENABLE_EVALUATE=1 or "node g.mjs --evaluate"')
const SYSTEM_DISABLED = fail('SYSTEM_DISABLED', 'forbidden: system-level mouse/keyboard/screenshot endpoints are disabled; enable them with option "enableSystem", env SCREENCTL_ENABLE_SYSTEM=1 (or start without "node g.mjs --no-system")')

// 權限表：誰能使用
const EVALUATE = { can: 'evaluate' }
const SYSTEM = { can: 'system' }
const PERMISSIONS = [
    ['GET /health', 'public'],
    ['POST /chrome/open', 'login'],
    ['GET /chrome', 'login'],
    ['DELETE /chrome', 'login'],
    ['POST /chrome/screenshot', 'login'],
    ['POST /chrome/navigate', 'login'],
    ['POST /chrome/evaluate', EVALUATE],
    ['POST /chrome/mouse/click', 'login'],
    ['POST /chrome/mouse/dblclick', 'login'],
    ['POST /chrome/mouse/drag', 'login'],
    ['POST /chrome/mouse/scroll', 'login'],
    ['POST /chrome/keyboard/key', 'login'],
    ['POST /chrome/keyboard/type', 'login'],
    ['POST /screenshot', SYSTEM],
    ['POST /mouse/click', SYSTEM],
    ['POST /mouse/dblclick', SYSTEM],
    ['POST /mouse/drag', SYSTEM],
    ['POST /mouse/scroll', SYSTEM],
    ['POST /keyboard/key', SYSTEM],
    ['POST /keyboard/type', SYSTEM],
]
// 19 條非公開路由與其合法之本體：即使驗證失效，被執行者也只是替身
const PRIVATE = [...OPS, { method: 'GET', path: '/chrome' }]
const byKey = (a, b) => (a[0] < b[0] ? -1 : 1)

const H = makeHarness({ defaults: () => ({ port: PORT, token: TOKEN }) })
const readEntries = (f) => (fs.existsSync(f) ? fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map((x) => JSON.parse(x)) : [])

describe('api-permissions：路由之權限', function() {
    this.timeout(30000)

    const st = genStubs()
    let nFile = 0

    // 起一個伺服器；ask 送請求、raw 送原始文字，皆等到伺服器端處理完才回傳；entries、text 為其操作紀錄與紀錄檔全文
    async function start(opt = {}) {
        const file = path.join(fdTmp, `audit-${++nFile}.jsonl`)
        const server = await H.start({ backend: st.backend, chromeManager: st.chromeManager, auditLogFile: file, ...opt })
        const tap = tapResponses(server)
        const port = opt.port || PORT
        return {
            server,
            ask: (o) => tap.request({ port, ...o }),
            raw: async (text) => {
                const n = tap.expect(1)
                const r = await rawSocket({ port, text })
                await tap.waitSeen(n)
                return r
            },
            entries: () => readEntries(file),
            text: () => fs.readFileSync(file, 'utf8'),
        }
    }

    before(() => {
        fs.rmSync(fdTmp, { recursive: true, force: true })
        fs.mkdirSync(fdTmp, { recursive: true })
        H.clearEnv()
        H.useFakeHome(path.join(fdTmp, 'home'))
        process.setMaxListeners(100)
    })
    beforeEach(() => st.reset())
    afterEach(() => H.stopAll())
    after(() => {
        H.restoreHome()
        H.restoreEnv()
        fs.rmSync(fdTmp, { recursive: true, force: true })
    })

    it('P1 全部路由與其宣告等於權限表（server.app.gate.table）；方法與路徑另以 server.table 核對', async () => {
        const { server } = await start()
        const declared = server.app.gate.table().map((r) => [`${r.method.toUpperCase()} ${r.path}`, r.gate])
        assert.deepEqual(declared.sort(byKey), [...PERMISSIONS].sort(byKey))
        const actual = server.table().map((r) => `${r.method.toUpperCase()} ${r.path}`)
        assert.deepEqual(actual.sort(), PERMISSIONS.map(([k]) => k).sort())
    })

    it('P2 19 條非公開路由：沒有權杖、權杖錯者皆 401（全文、www-authenticate），替身 0 次，各記一筆', async () => {
        const { ask, entries } = await start({ enableEvaluate: true })
        assert.equal(PRIVATE.length, 19)
        for (const { method, path: p, body } of PRIVATE) {
            for (const headers of [{}, auth(WRONG)]) {
                const r = await ask({ method, path: p, body, headers })
                assert.deepEqual([r.status, r.json, r.headers['www-authenticate']], [401, UNAUTHORIZED, 'Bearer'], `${method} ${p}`)
            }
        }
        assert.deepEqual(st.calls, [])
        const want = PRIVATE.flatMap(({ method, path: p }) => Array.from({ length: 2 }, () => [method, p, 401, 'UNAUTHORIZED', undefined]))
        assert.deepEqual(entries().map((e) => [e.method, e.path, e.status, e.denied, e.params]), want)
    })

    it('P2 宣告之本體長度超過上限而不送本體、沒有權杖 → 不等本體即 401', async () => {
        const { raw } = await start({ enableEvaluate: true })
        for (const { method, path: p } of PRIVATE) {
            const r = await raw(`${method} ${p} HTTP/1.1\r\nHost: 127.0.0.1:${PORT}\r\nContent-Type: application/json\r\nContent-Length: ${11 * 1024 * 1024}\r\nConnection: close\r\n\r\n`)
            assert.deepEqual([r.status, r.json], [401, UNAUTHORIZED], `${method} ${p}`)
        }
        assert.deepEqual(st.calls, [])
    })

    it('P3 關閉 evaluate 與系統級：8 條路由以正確權杖呼叫皆 403（全文），替身 0 次，操作紀錄之 denied 相同；其餘路由不受影響', async () => {
        const { ask, entries } = await start({ enableSystem: false })
        const closed = PERMISSIONS.filter(([, gate]) => typeof gate === 'object')
        assert.equal(closed.length, 8)
        for (const [key, gate] of closed) {
            const [method, p] = key.split(' ')
            const { body } = OPS.find((o) => o.path === p)
            const r = await ask({ method, path: p, body, headers: auth() })
            assert.deepEqual([r.status, r.json], [403, gate.can === 'evaluate' ? EVALUATE_DISABLED : SYSTEM_DISABLED], key)
        }
        assert.deepEqual(st.calls, [])
        assert.deepEqual(entries().map((e) => [`${e.method} ${e.path}`, e.status, e.denied]), closed.map(([key, gate]) => [key, 403, gate.can === 'evaluate' ? 'EVALUATE_DISABLED' : 'SYSTEM_DISABLED']))
        assert.equal((await ask({ method: 'POST', path: '/chrome/mouse/click', body: { x: 1, y: 2 }, headers: auth() })).status, 200)
    })

    it('P4 啟動後自加之路由：以 server.route 加入者 403 UNDECLARED；以 server.app.gate.route 加入者依其宣告，不認得之權限名稱一律 403', async () => {
        const { server, ask, entries } = await start({ enableEvaluate: true })
        let n = 0
        const route = (p) => ({
            method: 'GET',
            path: p,
            handler: () => {
                n += 1
                return { mine: true }
            },
        })
        server.route(route('/own/plain'))
        server.app.gate.route({ ...route('/own/public'), gate: 'public' })
        server.app.gate.route({ ...route('/own/login'), gate: 'login' })
        server.app.gate.route([{ ...route('/own/typo'), gate: { can: 'systen' } }, { ...route('/own/proto'), gate: { can: 'toString' } }])

        const { calls } = await H.captureConsole(async () => {
            const plain = await ask({ path: '/own/plain', headers: auth() })
            assert.deepEqual([plain.status, plain.json, n], [403, fail('UNDECLARED', 'forbidden'), 0])
            const pub = await ask({ path: '/own/public' })
            assert.deepEqual([pub.status, pub.json, n], [200, { mine: true }, 1])
            assert.equal((await ask({ path: '/own/login' })).status, 401)
            assert.equal((await ask({ path: '/own/login', headers: auth() })).status, 200)
            for (const p of ['/own/typo', '/own/proto']) {
                const r = await ask({ path: p, headers: auth() })
                assert.deepEqual([r.status, r.json, n], [403, fail('FORBIDDEN', 'forbidden'), 2], p)
            }
        })
        assert.equal(calls.length, 1, '主控台恰一則（沒有宣告之路由，屬程式寫錯）')
        assert.equal(calls[0][0], '[w-screenctl] request failed')
        assert.deepEqual([calls[0][1].kind, calls[0][1].status, calls[0][1].route], ['undeclared', 403, 'GET /own/plain'])
        assert.deepEqual(entries().map((e) => [e.path, e.status, e.denied]), [
            ['/own/plain', 403, 'UNDECLARED'],
            ['/own/login', 401, 'UNAUTHORIZED'],
            ['/own/login', 200, undefined],
            ['/own/typo', 403, 'FORBIDDEN'],
            ['/own/proto', 403, 'FORBIDDEN'],
        ])
    })

    // 以指定之安全設定建立關卡，掛在只聽 127.0.0.1 之 Hapi 上：驗證[綁非迴路位址]之設定而不實際對外監聽
    async function mountGate(cfg) {
        const { default: genGate } = await import('../src/genGate.mjs')
        const gate = genGate(resolveSecurity({ token: TOKEN, ...cfg }, {}))
        const server = Hapi.server({ port: PORT2, host: '127.0.0.1', info: { remote: true } })
        H.servers.push(server)
        const entries = []
        gate.attach(server)
        gate.route([{ method: 'GET', path: '/chrome', gate: 'login', handler: () => ({ ok: true }) }])
        server.events.on('response', (request) => entries.push(buildAuditEntry(request, gate.resultOf(request))))
        const tap = tapResponses(server)
        await server.start()
        return {
            entries,
            // hosts 可多個（重複之 Host 標頭）
            send: async ({ hosts, line = 'GET /chrome HTTP/1.1', headers = [`Authorization: Bearer ${TOKEN}`] }) => {
                const n = tap.expect(1)
                const text = [line, ...hosts.map((x) => `Host: ${x}`), ...headers, 'Connection: close', '', ''].join('\r\n')
                const r = await rawSocket({ port: PORT2, text })
                await tap.waitSeen(n)
                return r
            },
        }
    }

    it('P5 綁非迴路位址且未設 allowedHosts：不限主機名稱；格式不合或重複者 403，請求目標不含路徑者 400，各得一筆紀錄', async () => {
        const { send, entries } = await mountGate({ host: '0.0.0.0' })
        for (const host of ['anything.example', '100.64.0.1:7000', '127.0.0.1', '[::9]', '']) assert.equal((await send({ hosts: [host] })).status, 200, host) // 不限名稱者，空值亦不擋
        assert.equal(entries.splice(0).length, 5)

        const bad = [['bad host'], ['127.0.0.1:7000@evil.example'], ['127.0.0.1/x'], ['a\tb'], ['[::1'], ['a@b', 'localhost'], ['localhost', 'localhost']]
        for (const hosts of bad) {
            const r = await send({ hosts })
            assert.deepEqual([r.status, r.json], [403, FORBIDDEN_HOST], JSON.stringify(hosts))
        }
        assert.deepEqual(entries.splice(0).map((e) => [e.status, e.code, e.denied, e.ip]), bad.map(() => [403, 'FORBIDDEN_HOST', 'FORBIDDEN_HOST', '127.0.0.1']))

        for (const method of ['GET', 'HEAD', 'OPTIONS']) {
            for (const headers of [[], [`Authorization: Bearer ${TOKEN}`]]) {
                const r = await send({ hosts: ['anything.example'], line: `${method} x://anything.example HTTP/1.1`, headers })
                assert.deepEqual([r.status, r.json], [400, method === 'HEAD' ? null : BAD_REQUEST], method)
            }
        }
        const got = entries.splice(0)
        assert.equal(got.length, 6)
        for (const e of got) assert.deepEqual([e.path, e.status, e.code, e.denied, e.ip], ['', 400, 'BAD_REQUEST', 'BAD_REQUEST', '127.0.0.1'])
    })

    it('P5 設有 allowedHosts：只收清單所列名稱（IPv6 之各種寫法視為同一位址），本機名稱於綁非迴路位址時不自動加入', async () => {
        const { send, entries } = await mountGate({ host: '0.0.0.0', allowedHosts: ['screenctl.lan', '[::2]'] })
        for (const host of ['screenctl.lan', 'SCREENCTL.LAN:7000', '[::2]', '[::2]:7000', '[0:0:0:0:0:0:0:2]']) assert.equal((await send({ hosts: [host] })).status, 200, host)
        for (const host of ['[::3]', 'evil.example', 'screenctl.lan.evil.example', '127.0.0.1', 'bad host', 'screenctl.lan:', '']) {
            const r = await send({ hosts: [host] })
            assert.deepEqual([r.status, r.json], [403, FORBIDDEN_HOST], host)
        }
        assert.deepEqual(entries.map((e) => e.denied), [...Array(5).fill(undefined), ...Array(7).fill('FORBIDDEN_HOST')])
        for (const host of ['screenctl.lan', '[::2]']) {
            const r = await send({ hosts: [host], line: `GET x://${host} HTTP/1.1` })
            assert.deepEqual([r.status, r.json], [400, BAD_REQUEST], host)
        }
    })

    it('P6 allowedOrigins：清單內之來源可預檢與請求；其餘（含同一來源之其他寫法）403，不輸出放行標頭', async () => {
        const OK = 'https://dev.example'
        const { ask, entries } = await start({ allowedOrigins: [`${OK}:443`, 'http://localhost:3000/'] })
        const preflight = (origin) => ask({ method: 'OPTIONS', path: '/chrome/open', headers: { origin, 'access-control-request-method': 'POST', 'access-control-request-headers': 'authorization,content-type' } })
        for (const origin of [OK, 'http://localhost:3000']) {
            const r = await preflight(origin)
            assert.equal(r.status, 200)
            assert.equal(r.headers['access-control-allow-origin'], origin)
            assert.equal(r.headers['access-control-max-age'], '600')
            assert.equal(r.headers['access-control-allow-credentials'], undefined)
            const g = await ask({ path: '/chrome', headers: { ...auth(), origin } })
            assert.deepEqual([g.status, g.headers['access-control-allow-origin'], g.headers['access-control-allow-credentials']], [200, origin, undefined])
        }
        const n = entries().length
        const bad = [EVIL, 'null', `${OK}/`, `${OK}:443`, 'HTTPS://DEV.EXAMPLE', 'https://Dev.Example', 'http://localhost:03000', 'http://localhost:3000/', 'http://dev.example']
        for (const origin of bad) {
            for (const r of [await preflight(origin), await ask({ path: '/chrome', headers: { ...auth(), origin } })]) {
                assert.deepEqual([r.status, r.json, r.headers['access-control-allow-origin']], [403, FORBIDDEN_ORIGIN, undefined], origin)
            }
        }
        assert.deepEqual(entries().slice(n).map((e) => e.denied), Array(bad.length * 2).fill('FORBIDDEN_ORIGIN'))
    })

    describe('P7 原始請求行', () => {
        const LINES = ['Host: 127.0.0.1', 'Connection: close', '', '']
        const variants = [['沒有權杖', []], ['有權杖', [`Authorization: Bearer ${TOKEN}`]]]
        const pick = (e) => [e.method, e.path, e.status, e.ok, e.code, e.denied, e.params]

        for (const [label, headers] of variants) {
            it(`①請求目標不含路徑、OPTIONS *（${label}）→ 400 BAD_REQUEST 全文，各記一筆，替身 0 次`, async () => {
                const { raw, entries } = await start()
                for (const line of ['GET x://127.0.0.1', 'OPTIONS *']) {
                    const r = await raw([`${line} HTTP/1.1`, ...headers, ...LINES].join('\r\n'))
                    assert.deepEqual([r.status, r.json], [400, BAD_REQUEST], line)
                }
                assert.deepEqual(entries().map(pick), [
                    ['GET', '', 400, false, 'BAD_REQUEST', 'BAD_REQUEST', undefined],
                    ['OPTIONS', '*', 400, false, 'BAD_REQUEST', 'BAD_REQUEST', undefined],
                ])
                assert.deepEqual(st.calls, [])
            })

            it(`②請求行之主機與 Host 不同（${label}）→ 403 FORBIDDEN_HOST 全文，各記一筆（host 欄為標頭之值），替身 0 次`, async () => {
                const { raw, entries } = await start()
                for (const line of ['GET x://h.test', 'GET http://evil.example/chrome', 'POST http://evil.example/mouse/click']) {
                    const r = await raw([`${line} HTTP/1.1`, ...headers, ...LINES].join('\r\n'))
                    assert.deepEqual([r.status, r.json], [403, FORBIDDEN_HOST], line)
                }
                assert.deepEqual(entries().map((e) => [e.status, e.denied, e.host]), Array(3).fill([403, 'FORBIDDEN_HOST', '127.0.0.1']))
                assert.deepEqual(st.calls, [])
            })

            it(`③來源、Host 之檢查在前：請求目標不含路徑而來源或 Host 不允許（${label}）→ 403，各記一筆`, async () => {
                const { raw, entries } = await start()
                for (const line of ['GET x://127.0.0.1', 'OPTIONS *']) {
                    const r = await raw([`${line} HTTP/1.1`, `Origin: ${EVIL}`, ...headers, ...LINES].join('\r\n'))
                    assert.deepEqual([r.status, r.json], [403, FORBIDDEN_ORIGIN], line)
                }
                const h = await raw(['GET x://evil.example HTTP/1.1', 'Host: evil.example', ...headers, ...LINES.slice(1)].join('\r\n'))
                assert.deepEqual([h.status, h.json], [403, FORBIDDEN_HOST])
                assert.deepEqual(entries().map((e) => [e.status, e.denied]), [[403, 'FORBIDDEN_ORIGIN'], [403, 'FORBIDDEN_ORIGIN'], [403, 'FORBIDDEN_HOST']])
            })
        }

        it('④Host 為 [::1] 之其他寫法：同 [::1]（通過 Host 檢查，仍須權杖）', async () => {
            const { ask } = await start()
            for (const host of ['[::1]', '[0:0:0:0:0:0:0:1]', `[0:0:0:0:0:0:0:1]:${PORT}`]) {
                assert.equal((await ask({ path: '/chrome', headers: { ...auth(), host } })).status, 200, host)
                assert.deepEqual((await ask({ path: '/chrome', headers: { host } })).json, UNAUTHORIZED, host)
            }
        })
    })

    // 請求目標無法解析時，hapi 以其原文為 path：可能帶帳密與查詢字串
    it('AUD-03 被拒絕者之 path：無法解析之請求目標記 <invalid>，OPTIONS * 記 *，其餘不含查詢字串；紀錄檔全文不含所帶之帳密與查詢字串', async () => {
        const { raw, entries, text } = await start()
        const local = `127.0.0.1:${PORT}`
        const list = [
            ['GET http://127.0.0.1:99999/login?pw=FAKE-QUERY', local, [], 400, '<invalid>'],
            ['GET http://FAKE-USER:FAKE-PASS@127.0.0.1:99999/login', local, [], 400, '<invalid>'],
            ['GET *?pw=FAKE-QUERY', local, [], 400, '<invalid>'],
            ['OPTIONS *?pw=FAKE-QUERY', local, [], 400, '<invalid>'],
            ['OPTIONS *', local, [], 400, '*'],
            ['GET x://127.0.0.1?pw=FAKE-QUERY', '127.0.0.1', [], 400, ''], // 不含路徑
            ['GET /no-such?pw=FAKE-QUERY', 'evil.example', [], 403, '/no-such'],
            ['GET /no-such#FAKE-QUERY', 'evil.example', [], 403, '/no-such'],
            ['GET http://127.0.0.1:99999/login?pw=FAKE-QUERY', 'evil.example', [], 403, '<invalid>'],
            ['GET http://FAKE-USER:FAKE-PASS@127.0.0.1:99999/login', 'evil.example', [], 403, '<invalid>'],
            ['GET /no-such?pw=FAKE-QUERY', local, [`Origin: ${EVIL}`], 403, '/no-such'],
            ['GET *?pw=FAKE-QUERY', local, [`Origin: ${EVIL}`], 403, '<invalid>'],
        ]
        for (const auths of [[], [`Authorization: Bearer ${TOKEN}`]]) {
            for (const [line, host, headers, status] of list) {
                const r = await raw([`${line} HTTP/1.1`, `Host: ${host}`, ...headers, ...auths, 'Connection: close', '', ''].join('\r\n'))
                assert.equal(r.status, status, line)
            }
        }
        const want = list.map(([line, , , status, p]) => [line.split(' ')[0], status, p])
        assert.deepEqual(entries().map((e) => [e.method, e.status, e.path]), [...want, ...want])
        assert.ok(!/FAKE|\?|pw=/.test(text()), text())
    })

    it('路徑不為空而未註冊者 → 404（全文），不記；自加之路由帶路徑參數而該段無法解碼者 → 400，記一筆且為被拒絕者', async () => {
        const { server, ask, entries } = await start()
        for (const p of ['/', '//', '/%20', '/%zz', '/no/such/route']) {
            const r = await ask({ path: p, headers: auth() })
            assert.deepEqual([r.status, r.json], [404, fail('NOT_FOUND', 'not found')], p)
        }
        assert.deepEqual(entries(), [])
        server.app.gate.route({ method: 'GET', path: '/x/{id}', gate: 'login', handler: () => ({ ok: true }) })
        const r = await ask({ path: '/x/%zz', headers: auth() })
        assert.deepEqual([r.status, r.json], [400, BAD_REQUEST])
        assert.deepEqual(entries().map((e) => [e.method, e.path, e.status, e.denied]), [['GET', '/x/%zz', 400, 'BAD_REQUEST']])
    })
})
