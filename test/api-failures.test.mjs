// api：失敗之回覆、操作紀錄與主控台（帳本 FAIL-01；GATE-01 之失敗回覆）
//
// 直打真實 Hapi server（真 port、真 HTTP）；系統後端與 Chrome 管理器為替身；/chrome/open 之導頁、啟動、關閉失敗用內建 ChromeManager，
// 其 BrowserType 由 wpw.setBrowserTypeForTest 換成替身。不操作桌面、不起瀏覽器。
// 回覆之本文一律全文比對；例外原文以 SECRET 標出，除 logDetail、funLog 外不得出現於任何輸出。
// 同步：伺服器端之 response 事件（test/tools/respTap.mjs），操作紀錄此時已同步寫入。埠：8803～8806。

import assert from 'node:assert/strict'
import fs from 'node:fs'
import net from 'node:net'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import wpw from 'w-playwright'
import { makeHarness } from './tools/apiHarness.mjs'
import { OPS, genStubs, opOf } from './tools/opStubs.mjs'
import { guard, tapResponses } from './tools/respTap.mjs'

const fdTest = path.dirname(fileURLToPath(import.meta.url))
const fdTmp = path.join(fdTest, '_tmp', 'api-failures')

const TOKEN = 'failures-token-0123456789abcdef'
const PORT = 8803
const PORT_CHROME = 8804
const PORT_LOG = 8805
const PORT_BODY = 8806

const SECRET = 'SECRET-original-text'
const LABEL = '[w-screenctl] request failed'

const auth = { authorization: `Bearer ${TOKEN}` }
const fail = (code, error, retry = 'never') => ({ ok: false, error, code, retry })
const UNKNOWN = fail('UNKNOWN', 'the operation failed')
const BAD_REQUEST = fail('BAD_REQUEST', 'bad request')
const NOT_OPEN = fail('CHROME_NOT_OPEN', 'chrome is not open', 'after_recovery')
const BAD_KEY = fail('VALIDATION', '"keys" has an unknown key name')

const H = makeHarness({ defaults: () => ({ token: TOKEN, enableEvaluate: true }) })
const readText = (f) => (fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : '')

describe('api-failures：失敗之回覆與紀錄', function() {
    this.timeout(30000)

    const st = genStubs()
    let nFile = 0

    // 起一個伺服器；ask 等到伺服器端處理完才回傳；entries 取走目前之操作紀錄
    async function start(port, opt = {}) {
        const file = path.join(fdTmp, `audit-${++nFile}.jsonl`)
        const server = await H.start({ port, backend: st.backend, chromeManager: st.chromeManager, auditLogFile: file, ...opt })
        const tap = tapResponses(server)
        let nRead = 0
        return {
            server,
            tap,
            ask: (o) => tap.request({ port, headers: auth, ...o }),
            askOp: (op, more = {}) => tap.request({ port, method: op.method, path: op.path, body: op.body, headers: auth, ...more }),
            auditText: () => readText(file),
            entries: () => {
                const rows = readText(file).split('\n').filter(Boolean).map((x) => JSON.parse(x))
                const got = rows.slice(nRead)
                nRead = rows.length
                return got
            },
        }
    }

    before(() => {
        fs.rmSync(fdTmp, { recursive: true, force: true })
        fs.mkdirSync(fdTmp, { recursive: true })
        H.clearEnv()
        process.setMaxListeners(100)
    })
    beforeEach(() => st.reset())
    afterEach(() => H.stopAll())
    after(() => {
        H.restoreEnv()
        fs.rmSync(fdTmp, { recursive: true, force: true })
    })

    it('F1 17 條操作路由，失敗為 Error、字串、null → 500 固定文字；原文不進回覆、操作紀錄、主控台；主控台恰一則摘要', async () => {
        const { askOp, entries, auditText } = await start(PORT)
        const ops = OPS.filter((o) => o.path !== '/chrome/evaluate')
        assert.equal(ops.length, 17)
        for (const op of ops) {
            for (const err of [new Error(`${SECRET} C:\\secret\\a.txt`), SECRET, null]) {
                st.calls.length = 0
                st.impl = (name) => (name === op.stub ? Promise.reject(err) : undefined)
                const label = `${op.method} ${op.path} ${err === null ? 'null' : typeof err}`
                const { r, out, calls } = await H.captureConsole(() => askOp(op))
                assert.deepEqual([r.status, r.json], [500, UNKNOWN], label)
                assert.equal(st.calls[0][0], op.stub, label)
                assert.equal(calls.length, 1, label)
                assert.equal(calls[0][0], LABEL, label)
                assert.deepEqual([calls[0][1].kind, calls[0][1].status, calls[0][1].route], ['UNKNOWN', 500, `${op.method} ${op.path}`], label)
                assert.ok(!out.includes(SECRET) && !r.text.includes(SECRET), label)
                const got = entries()
                assert.equal(got.length, 1, label)
                assert.deepEqual([got[0].path, got[0].status, got[0].ok, got[0].code, got[0].denied], [op.path, 500, false, 'UNKNOWN', undefined], label)
            }
        }
        assert.ok(!auditText().includes(SECRET))
    })

    it('F2 evaluate 之腳本自己之錯誤 → 500 UNKNOWN，error 為其原文（含 timeout、closed 字樣或名為 TimeoutError 者亦同）；主控台不含該文字', async () => {
        const { askOp, entries } = await start(PORT)
        const list = [
            new Error('page.evaluate: ReferenceError: foo is not defined'),
            new Error('page.evaluate: Error: fetch timeout'),
            new Error('page.evaluate: Error: Target element is closed'),
            Object.assign(new Error('page.evaluate: TimeoutError: mine'), { name: 'TimeoutError' }),
            new Error('page.evaluate: Error: Unknown key: "a"'),
            'a plain string',
        ]
        for (const err of list) {
            st.impl = () => Promise.reject(err)
            const text = typeof err === 'string' ? err : err.message
            const { r, out, calls } = await H.captureConsole(() => askOp(opOf('/chrome/evaluate')))
            assert.deepEqual([r.status, r.json], [500, fail('UNKNOWN', text)], text)
            assert.equal(calls.length, 1, text)
            assert.deepEqual([calls[0][0], calls[0][1].kind, calls[0][1].status], [LABEL, 'UNKNOWN', 500], text)
            assert.ok(!out.includes(text.replace('page.evaluate: ', '')), text)
        }
        assert.deepEqual(entries().map((e) => [e.status, e.ok, e.code]), list.map(() => [500, false, 'UNKNOWN']))
    })

    it('F3 evaluate 之結果無法序列化（BigInt、循環參照）→ 500 BAD_RESPONSE；undefined、物件、陣列 → 200，形狀不變', async () => {
        const { askOp, entries } = await start(PORT)
        const loop = { a: 1 }
        loop.self = loop
        for (const v of [10n, loop]) {
            st.impl = () => v
            const { r, calls } = await H.captureConsole(() => askOp(opOf('/chrome/evaluate')))
            assert.deepEqual([r.status, r.json], [500, fail('BAD_RESPONSE', 'internal server error')])
            assert.deepEqual(calls.map((c) => [c[0], c[1].kind, c[1].status]), [[LABEL, 'badResponse', 500]])
        }
        const ok = [[undefined, '{"ok":true}'], [{ a: [1, null] }, '{"ok":true,"result":{"a":[1,null]}}'], [[], '{"ok":true,"result":[]}']]
        for (const [v, text] of ok) {
            st.impl = () => v
            const { r, calls } = await H.captureConsole(() => askOp(opOf('/chrome/evaluate')))
            assert.deepEqual([r.status, r.text, calls.length], [200, text, 0])
        }
        assert.deepEqual(entries().map((e) => [e.status, e.ok, e.code]), [[500, false, 'BAD_RESPONSE'], [500, false, 'BAD_RESPONSE'], [200, true, undefined], [200, true, undefined], [200, true, undefined]])
    })

    it('F4 由框架直接拒絕者（本體、內容型別、Cookie 標頭、未知路徑）→ 同一形狀；操作紀錄有 code 而沒有 denied', async () => {
        const { ask, tap, entries } = await start(PORT)
        const nav = (more) => ask({ method: 'POST', path: '/chrome/navigate', ...more, headers: { ...auth, ...more.headers } })
        const pick = (e) => [e.method, e.path, e.status, e.ok, e.code, e.denied]
        const cookie = { cookie: 'a="b' }
        const OVER = `{}${' '.repeat(10 * 1024 * 1024)}` // 合法之 JSON，只有長度超過上限

        const { calls } = await H.captureConsole(async () => {
            const list = [
                [await nav({ body: '{bad' }), 400, BAD_REQUEST],
                [await nav({ body: 'not gzip', headers: { 'content-encoding': 'gzip', 'content-type': 'application/json' } }), 400, BAD_REQUEST],
                [await nav({ body: OVER, headers: { 'content-type': 'application/json', 'content-length': String(OVER.length) } }), 413, fail('BODY_TOO_LARGE', 'payload too large')],
                [await nav({ body: 'x', headers: { 'content-type': 'application/x-thing' } }), 415, fail('BAD_MEDIA_TYPE', 'unsupported media type')],
            ]
            for (const [r, status, json] of list) assert.deepEqual([r.status, r.json], [status, json], json.code)
            assert.deepEqual(entries().map(pick), list.map(([, status, json]) => ['POST', '/chrome/navigate', status, false, json.code, undefined]))

            for (const [method, p] of [['POST', '/no/such/route'], ['PUT', '/chrome']]) {
                const r = await ask({ method, path: p })
                assert.deepEqual([r.status, r.json], [404, fail('NOT_FOUND', 'not found')], p)
            }
            for (const [p, headers] of [['/chrome', { ...auth, ...cookie }], ['/chrome', cookie], ['/health', cookie]]) {
                const r = await ask({ path: p, headers })
                assert.deepEqual([r.status, r.json], [400, BAD_REQUEST], p)
            }
            assert.deepEqual(entries().map(pick), Array(2).fill(['GET', '/chrome', 400, false, 'BAD_REQUEST', undefined]), '404 與 /health 不記')
        })
        assert.deepEqual(calls, [], '請求端之錯誤不寫主控台')
        assert.deepEqual(st.calls, [])

        // 以 chunked 送出而超過上限：收到一半才知道過大，只能中斷連線
        const n = tap.expect(1)
        const got = await guard(new Promise((resolve) => {
            const chunks = []
            const sock = net.connect({ host: '127.0.0.1', port: PORT }, () => {
                sock.write(`POST /chrome/navigate HTTP/1.1\r\nHost: 127.0.0.1\r\nAuthorization: Bearer ${TOKEN}\r\nContent-Type: application/json\r\nTransfer-Encoding: chunked\r\nConnection: close\r\n\r\n${OVER.length.toString(16)}\r\n`)
                sock.write(OVER)
            })
            sock.on('data', (c) => chunks.push(c))
            sock.on('error', () => {})
            sock.on('close', () => resolve(Buffer.concat(chunks).toString('utf8')))
        }), '連線未中斷')
        await tap.waitSeen(n)
        assert.equal(got, '')
        assert.deepEqual(entries().map(pick), [['POST', '/chrome/navigate', 499, false, 'ABORTED', undefined]])
    })

    describe('內建 Chrome 管理器（BrowserType 為替身）', () => {
        let restore = null
        let onGoto = null
        let onClose = null
        let onLaunch = null
        let die = null // 使最近一次啟動之 Chrome 自行結束

        const genContext = () => {
            let closed = false
            let url = 'about:blank'
            const page = {
                url: () => url,
                goto: async (u) => {
                    if (onGoto) await onGoto(u)
                    url = u
                },
            }
            return {
                isClosed: () => closed,
                pages: () => [page],
                newPage: async () => page,
                once: (name, f) => {
                    if (name !== 'close') return
                    die = () => {
                        closed = true
                        f()
                    }
                },
                close: async () => {
                    if (onClose) await onClose()
                    closed = true
                },
            }
        }

        beforeEach(() => {
            onGoto = onClose = onLaunch = null
            restore = wpw.setBrowserTypeForTest({
                launch: async () => {
                    throw new Error('non-persistent launch must not be used')
                },
                launchPersistentContext: async () => {
                    if (onLaunch) await onLaunch()
                    return genContext()
                },
            })
        })
        afterEach(() => restore())

        const open = (more) => start(PORT_CHROME, { chromeManager: undefined, fdUserData: path.join(fdTmp, 'profile'), ...more })

        it('F5 新開與重用時導頁失敗 → 200、gotoOk:false、gotoError 為固定文字；主控台不含網址', async () => {
            const { ask } = await open()
            onGoto = (u) => Promise.reject(new Error(`page.goto: net::ERR_NAME_NOT_RESOLVED at ${u}\nCall log:\n  - navigating to "${u}"`))
            for (const reused of [false, true]) {
                const { r, out, calls } = await H.captureConsole(() => ask({ method: 'POST', path: '/chrome/open', body: { url: `https://nohost.example/?q=${SECRET}-${reused}` } }))
                assert.deepEqual([r.status, r.json], [200, { ok: true, state: 'open', url: 'about:blank', reused, gotoOk: false, gotoError: 'navigation failed: net::ERR_NAME_NOT_RESOLVED' }])
                assert.deepEqual(calls.map((c) => [c[0], c[1].reason]), [['[w-screenctl] goto failed', 'navigation failed: net::ERR_NAME_NOT_RESOLVED']])
                assert.ok(!out.includes(SECRET))
            }
        })

        it('F6 關閉失敗 → 500 CLOSE_FAILED；關閉失敗、啟動失敗後之 GET /chrome：lastError 為固定文字；原文不進回覆與主控台', async () => {
            const { ask, entries } = await open()
            assert.equal((await ask({ method: 'POST', path: '/chrome/open', body: {} })).json.ok, true)
            onClose = () => Promise.reject(new Error(`${SECRET} close`))
            entries()
            for (const label of ['關閉失敗', '再次關閉']) {
                const c = await H.captureConsole(() => ask({ method: 'DELETE', path: '/chrome' }))
                assert.deepEqual([c.r.status, c.r.json], [500, fail('CLOSE_FAILED', 'failed to close chrome')], label)
                assert.ok(!c.out.includes(SECRET), label)
                assert.deepEqual(entries().map((e) => [e.path, e.status, e.ok, e.code]), [['/chrome', 500, false, 'CLOSE_FAILED']], label)
            }
            assert.deepEqual((await ask({ path: '/chrome' })).json, { driver: 'playwright', state: 'closed', lastError: 'close_failed: the operation failed' })

            onLaunch = () => Promise.reject(new Error(`${SECRET} launch`))
            const l = await H.captureConsole(() => ask({ method: 'POST', path: '/chrome/open', body: {} }))
            assert.deepEqual([l.r.status, l.r.json], [500, fail('UNKNOWN', 'browser launch failed')])
            assert.ok(!l.out.includes(SECRET))
            assert.deepEqual((await ask({ path: '/chrome' })).json, { driver: 'playwright', state: 'closed', lastError: 'browser launch failed' })
        })

        it('CHR-01 Chrome 自行結束後：DELETE /chrome 回 closed:false，GET /chrome 仍有原因；重新開啟並正常關閉後才沒有', async () => {
            const { ask } = await open()
            const get = async () => (await ask({ path: '/chrome' })).json
            const del = async () => (await ask({ method: 'DELETE', path: '/chrome' })).json
            await ask({ method: 'POST', path: '/chrome/open', body: {} })
            die()
            const DEAD = { driver: 'playwright', state: 'closed', lastError: 'context closed unexpectedly' }
            assert.deepEqual(await get(), DEAD)
            assert.deepEqual(await del(), { ok: true, closed: false, reason: 'closed' })
            assert.deepEqual(await get(), DEAD)
            assert.equal((await ask({ method: 'POST', path: '/chrome/open', body: {} })).json.reused, false)
            assert.deepEqual(await del(), { ok: true, closed: true })
            assert.deepEqual(await get(), { driver: 'playwright', state: 'closed' })
        })
    })

    it('F7 不認得之鍵名（頁面級、系統級）→ 400 VALIDATION 固定文字，不含所送之鍵名', async () => {
        const { ask, entries } = await start(PORT)
        // 第三列為後端仍可能拒絕之情形（通過鍵名判定而後端之語法不收）
        const cases = [
            ['/chrome/keyboard/key', 'abc', 'keyboard.press: Unknown key: "abc"', 1],
            ['/keyboard/key', 'abc', '', 0],
            ['/keyboard/key', 'F5', 'xdotoolToAhk: unknown key "F5"', 1],
        ]
        for (const [p, keys, message, nCall] of cases) {
            let n = 0
            st.impl = (name) => {
                if (!/press|keyboardKey/.test(name)) return undefined
                n += 1
                return Promise.reject(new Error(message))
            }
            const { r, calls } = await H.captureConsole(() => ask({ method: 'POST', path: p, body: { keys } }))
            assert.deepEqual([r.status, r.json, calls.length, n], [400, BAD_KEY, 0, nCall], `${p} ${keys}`)
        }
        assert.deepEqual(entries().map((e) => [e.status, e.code, e.denied, e.params]), [
            [400, 'VALIDATION', undefined, { keys: '<key>' }],
            [400, 'VALIDATION', undefined, undefined],
            [400, 'VALIDATION', undefined, { keys: 'F5' }],
        ])
    })

    it('KEY-02 /keyboard/key：鍵名於進後端之前判定，後端收到正規化後之寫法；所送之鍵名不出現在回覆、紀錄與主控台', async () => {
        const { ask, auditText } = await start(PORT)
        const got = []
        st.impl = (name, ...a) => {
            if (name === 'backend.keyboardKey') got.push(a[0])
        }
        const post = (keys) => ask({ method: 'POST', path: '/keyboard/key', body: { keys } })
        const { out } = await H.captureConsole(async () => {
            for (const keys of ['SecretName', 'ctrl+SecretName', 'SecretName+a', 'ctrl+minus', 'AppsKey', 'ctrl++', 'ctrl+ ']) {
                const r = await post(keys)
                assert.deepEqual([r.status, r.json], [400, BAD_KEY], keys)
            }
            for (const keys of ['Enter', ' Control + v ', 'ctrl+-', 'Win']) {
                const r = await post(keys)
                assert.deepEqual([r.status, r.json], [200, { ok: true }], keys)
            }
        })
        assert.deepEqual(got, ['Return', 'ctrl+v', 'ctrl+-', 'super'])
        assert.ok(!/SecretName/.test(out + auditText()))
        // 頁面級之鍵名為 Playwright 之寫法，不受此判定限制
        assert.deepEqual((await ask({ method: 'POST', path: '/chrome/keyboard/key', body: { keys: 'KeyA' } })).json, { ok: true })
    })

    it('F8 Chrome 未開啟、操作期間關閉 → 503 CHROME_NOT_OPEN；系統級操作之失敗不受 Chrome 是否開啟影響', async () => {
        const { askOp, entries } = await start(PORT)
        const pages = OPS.filter((o) => o.lane.startsWith('page'))
        assert.equal(pages.length, 9)
        for (const op of pages) {
            st.reset()
            st.open = false
            const r = await H.captureConsole(() => askOp(op))
            assert.deepEqual([r.r.status, r.r.json], [503, NOT_OPEN], op.path)
            assert.deepEqual(st.calls, [], op.path)
        }
        for (const op of pages) {
            st.reset()
            st.impl = (name) => {
                if (name !== op.stub) return undefined
                st.open = false
                return Promise.reject(new Error(`${SECRET} something else`))
            }
            const r = await H.captureConsole(() => askOp(op))
            assert.deepEqual([r.r.status, r.r.json], [503, NOT_OPEN], op.path)
        }
        assert.deepEqual(entries().map((e) => [e.status, e.code]), Array(18).fill([503, 'CHROME_NOT_OPEN']))
        st.reset()
        st.open = false
        st.impl = () => Promise.reject(new Error('x'))
        const r = await H.captureConsole(() => askOp(opOf('/mouse/click')))
        assert.deepEqual([r.r.status, r.r.json], [500, UNKNOWN])
    })

    it('F9 例外原文之去處：皆無 → 不輸出；logDetail:true → 主控台；給 funLog → 其第 3 個引數，主控台 0 則', async () => {
        const op = opOf('/mouse/click')
        const run = async (opt) => {
            st.impl = () => Promise.reject(new Error(SECRET))
            const { server, askOp } = await start(PORT_LOG, opt)
            const got = await H.captureConsole(() => askOp(op))
            await H.stop(server)
            assert.deepEqual([got.r.status, got.r.json], [500, UNKNOWN])
            return got
        }
        const none = await run({})
        assert.equal(none.calls.length, 1)
        assert.ok(!none.out.includes(SECRET))

        const detail = await run({ logDetail: true })
        assert.equal(detail.calls.length, 1)
        assert.ok(detail.out.includes(SECRET))

        const logs = []
        const custom = await run({ funLog: (...args) => logs.push(args) })
        assert.deepEqual(custom.calls, [])
        assert.equal(logs.length, 1)
        const [label, safe, detailOf] = logs[0]
        assert.deepEqual([label, safe.kind, safe.status], [LABEL, 'UNKNOWN', 500])
        assert.ok(!JSON.stringify(safe).includes(SECRET))
        assert.equal(detailOf.message, SECRET)

        // Chrome 管理器自己之紀錄走同一個出口
        const logs2 = []
        const restore = wpw.setBrowserTypeForTest({
            launch: () => Promise.reject(new Error('unused')),
            launchPersistentContext: async () => ({
                isClosed: () => false,
                pages: () => [{ url: () => 'about:blank', goto: () => Promise.reject(new Error(SECRET)) }],
                once: () => {},
                close: () => Promise.reject(new Error(`${SECRET} close`)),
            }),
        })
        try {
            const { ask } = await start(PORT_LOG, { chromeManager: undefined, fdUserData: path.join(fdTmp, 'profile-log'), funLog: (...args) => logs2.push(args) })
            const { r, calls } = await H.captureConsole(async () => [
                await ask({ method: 'POST', path: '/chrome/open', body: { url: 'https://example.com/' } }),
                await ask({ method: 'DELETE', path: '/chrome' }),
            ])
            assert.deepEqual([r.map((x) => x.status), r[0].json.gotoError, calls.length], [[200, 500], 'the operation failed', 0])
            assert.deepEqual(logs2.slice(0, 2).map(([l, s, d]) => [l, s, d.message]), [
                ['[w-screenctl] goto failed', { reason: 'the operation failed' }, SECRET],
                ['[w-screenctl] context.close failed; chromium may leak', { reason: 'the operation failed' }, `${SECRET} close`],
            ])
            // 其後為 DELETE 本身之 500，與其他操作之失敗同一種紀錄
            assert.deepEqual(logs2.slice(2).map(([l, s, d]) => [l, s.kind, s.status, d.message]), [[LABEL, 'CLOSE_FAILED', 500, 'failed to close chrome']])
        }
        finally {
            restore()
        }
    })

    it('F10 本體沒有在時限內送完：補完者 408；一直不補完者由伺服器中斷連線；沒有權杖者不等本體即 401', async function() {
        this.timeout(30000)
        const { tap, entries } = await start(PORT_BODY)
        const BODY = '{"url":"https://example.com/"}'
        // 送出標頭與前半之本體；lateMs 後補完（不給則不補）。用戶端自己等 20 秒才放棄，故先中斷連線者必為伺服器
        const send = (token, lateMs) => {
            tap.expect(1)
            return new Promise((resolve) => {
                const t0 = Date.now()
                const chunks = []
                let giveUp = false
                let timer = null
                const sock = net.connect({ host: '127.0.0.1', port: PORT_BODY }, () => {
                    sock.write(`POST /chrome/navigate HTTP/1.1\r\nHost: 127.0.0.1\r\n${token ? `Authorization: Bearer ${token}\r\n` : ''}Content-Type: application/json\r\nContent-Length: ${BODY.length}\r\nConnection: close\r\n\r\n${BODY.slice(0, 5)}`)
                    if (lateMs) timer = setTimeout(() => sock.write(BODY.slice(5)), lateMs)
                })
                sock.setTimeout(20000, () => {
                    giveUp = true
                    sock.destroy()
                })
                sock.on('data', (c) => chunks.push(c))
                sock.on('error', () => {})
                sock.on('close', () => {
                    clearTimeout(timer)
                    const text = Buffer.concat(chunks).toString('utf8')
                    resolve({ text, giveUp, ms: Date.now() - t0, status: Number(/^HTTP\/1\.1 (\d{3})/.exec(text)?.[1] || 0), body: text.split('\r\n\r\n')[1] })
                })
            })
        }
        const { r, calls } = await H.captureConsole(() => Promise.all([send(TOKEN, 10500), send(TOKEN), send('')]))
        await tap.waitSeen(3)
        const [late, never, anonymous] = r
        assert.deepEqual([late.status, JSON.parse(late.body)], [408, fail('BODY_TIMEOUT', 'request timeout')])
        assert.deepEqual([never.text, never.giveUp], ['', false])
        assert.deepEqual([anonymous.status, JSON.parse(anonymous.body)], [401, fail('UNAUTHORIZED', 'unauthorized')])
        assert.ok(anonymous.ms < 5000, `沒有權杖者不應等本體：${anonymous.ms}ms`)
        const got = entries().map((e) => [e.path, e.status, e.ok, e.code, e.denied, e.params]).sort((a, b) => a[1] - b[1])
        assert.deepEqual(got, [
            ['/chrome/navigate', 401, false, 'UNAUTHORIZED', 'UNAUTHORIZED', undefined],
            ['/chrome/navigate', 408, false, 'BODY_TIMEOUT', undefined, undefined],
            ['/chrome/navigate', 499, false, 'BODY_TIMEOUT', undefined, undefined],
        ])
        assert.deepEqual(st.calls, [])
        assert.deepEqual(calls, [])
    })
})
