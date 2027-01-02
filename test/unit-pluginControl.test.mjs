// 外掛之核心（規則帳本 PLG-03～PLG-09、PLG-11）：以假殼、假儲存驗狀態轉換，連線為真（本檔自備之伺服器扮演對方）
//
// 假殼不含任何瀏覽器之功能：本檔通過即表示核心不依賴 chrome.debugger。
import assert from 'node:assert/strict'
import { WebSocketServer } from 'ws'
import { isUrlOk } from '../src/plugin/core/commands.js'
import createControl from '../src/plugin/core/control.js'
import { genFail } from '../src/plugin/core/link.js'
import { PROTOCOL, LIMITS, CLOSE } from '../src/plugin/core/protocol.js'
import { genNonce, genProof, checkProof } from '../src/plugin/core/pairing.js'

const CODE = 'pairing-code-0123456789'
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const until = async (fn, label) => {
    const t = Date.now()
    for (;;) {
        const r = await fn()
        if (r) return r
        if (Date.now() - t > 5000) throw new Error(`no result in 5 s: ${label}`)
        await sleep(5)
    }
}

// 對方：扮演伺服器。mode 為 good（持有同一配對碼）、bad（證明不符）、eager（同 bad，且不等對方即下指令）、version（協定版本不符）、other（不是本服務）、mute（不回應）
async function startServer({ mode = 'good', port = 0, code = CODE } = {}) {
    const wss = new WebSocketServer({ host: '127.0.0.1', port })
    await new Promise((resolve) => wss.on('listening', resolve))
    const s = { mode, all: [], raw: [], ws: null, nConnect: 0, codes: [], grants: [], isGranting: true, isAnswering: true }
    wss.on('connection', (ws, req) => {
        s.nConnect += 1
        s.ws = ws
        s.path = req.url
        ws.on('close', (c) => s.codes.push(c))
        const nonce = genNonce()
        let hello = null
        ws.on('message', async (data) => {
            s.raw.push(data.toString('utf8'))
            const m = JSON.parse(data.toString('utf8'))
            s.all.push(m)
            const say = (msg) => ws.send(JSON.stringify(msg))
            if (m.type === 'hello') {
                hello = m
                if (s.mode === 'mute') return
                if (s.mode === 'other') return ws.send('hi')
                say({ type: 'welcome', protocol: s.mode === 'version' ? PROTOCOL + 1 : PROTOCOL, nonce, mac: await genProof(['bad', 'eager'].includes(s.mode) ? `${CODE}X` : code, 'server', m.nonce, nonce) })
                if (s.mode === 'eager') say({ type: 'cmd', id: 1, grant: 'ab'.repeat(16), op: 'url', args: {}, ms: 1000 })
            }
            else if (m.type === 'prove') {
                s.isProven = await checkProof(code, 'plugin', hello.nonce, nonce, m.mac)
                say({ type: 'ready' })
            }
            else if (m.type === 'grant' && s.isAnswering) {
                const grant = genNonce().slice(0, 32)
                s.grants.push(grant)
                say(s.isGranting ? { type: 'granted', grant } : { type: 'refused' })
            }
            else if (m.type === 'resume' && s.isAnswering) {
                say(s.grants.at(-1) === m.grant ? { type: 'granted', grant: m.grant } : { type: 'refused' })
            }
        })
    })
    let nId = 0
    return Object.assign(s, {
        url: `http://127.0.0.1:${wss.address().port}`,
        port: wss.address().port,
        seen: (type) => s.all.filter((m) => m.type === type),
        last: (type) => s.all.filter((m) => m.type === type).at(-1),
        say: (msg) => s.ws.send(JSON.stringify(msg)),
        // 下一則指令並等結果
        cmd: async (op, args = {}, { grant = s.grants.at(-1), ms = 2000 } = {}) => {
            nId += 1
            const id = nId
            s.say({ type: 'cmd', id, grant, op, args, ms })
            return until(() => s.all.find((m) => m.type === 'result' && m.id === id), `result of ${op}`)
        },
        stop: () => new Promise((resolve) => {
            for (const ws of wss.clients) ws.terminate()
            wss.close(resolve)
        }),
    })
}

// 假殼：全部殼共用一份紀錄；每個殼負責一個分頁
function genDrivers() {
    const d = { log: [], tabs: new Map(), nTab: 100, fails: {}, delay: {}, isFileOk: false }
    d.create = () => {
        let tabId = null
        const act = (name, value) => async (...args) => {
            d.log.push([name, tabId, ...args])
            if (d.delay[name]) await (d.delay[name] === Infinity ? new Promise(() => {}) : sleep(d.delay[name]))
            if (d.fails[name]) throw d.fails[name]
            return typeof value === 'function' ? value(...args) : value
        }
        const self = {
            attach: async (id) => {
                tabId = id
                await act('attach')()
                d.tabs.set(id, self)
            },
            detach: act('detach', () => {
                d.tabs.delete(tabId)
            }),
            info: async () => ({ browser: 'chrome', version: '1.0', platform: 'win', input: 'native', isFileOk: d.isFileOk, url: tabId === null ? '' : `https://example.com/${tabId}`, title: tabId === null ? '' : `title ${tabId}` }),
            navigate: act('navigate', (url) => url),
            screenshot: act('screenshot', () => ({ data: PNG_1x1, width: 1, height: 1 })),
            evaluate: act('evaluate', (script) => ({ value: script })),
            mouse: act('mouse'),
            wheel: act('wheel'),
            key: act('key'),
            insertText: act('insertText'),
            openTab: act('openTab', () => {
                d.nTab += 1
                return d.nTab
            }),
            closeTab: act('closeTab'),
            onUrl: (fn) => {
                self.url = fn
            },
            onLost: (fn) => {
                self.lost = fn
                d.last = self
            },
        }
        return self
    }
    d.of = (name, tabId) => d.log.filter((e) => e[0] === name && (tabId === undefined || e[1] === tabId))
    return d
}
const PNG_1x1 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='

const genStore = (init = {}) => {
    const data = { ...init }
    return {
        data,
        get: async (keys) => Object.fromEntries([keys].flat().filter((k) => k in data).map((k) => [k, structuredClone(data[k])])),
        set: async (o) => {
            Object.assign(data, structuredClone(o))
        },
        remove: async (k) => {
            delete data[k]
        },
    }
}

const KEY = { kind: 'key', key: 'Shift', code: 'ShiftLeft', keyCode: 16, location: 1, text: '', modifiers: 8, isRepeat: false, commands: [] }
const MOUSE = { kind: 'mouse', x: 5, y: 6, button: 'left', buttons: 1, clickCount: 1, modifiers: 0 }

describe('unit-pluginControl：外掛之核心', () => {

    let server
    const servers = []
    const controls = []
    const start = async (o) => {
        const s = await startServer(o)
        servers.push(s)
        return s
    }
    // 產生一個外掛；給 from 者沿用其儲存與殼，如同背景程式被收掉後再起
    const genPlugin = ({ url = server.url, limits = {}, local = {}, from } = {}) => {
        const p = {
            drivers: from ? from.drivers : genDrivers(),
            local: from ? from.local : genStore({ server: url, token: CODE, ...local }),
            session: from ? from.session : genStore(),
            phases: [],
            nAlive: 0,
        }
        p.control = createControl({
            createDriver: p.drivers.create,
            local: p.local,
            session: p.session,
            keepAlive: async () => {
                p.nAlive += 1
            },
            onChange: (v) => p.phases.push(v),
            limits: { ...LIMITS, msRetry: 20, ...limits },
        })
        p.phase = (phase) => until(async () => {
            const v = await p.control.view()
            return v.phase === phase && v
        }, `phase ${phase}`)
        controls.push(p.control)
        return p
    }

    beforeEach(async () => {
        server = await start()
    })
    afterEach(async () => {
        for (const c of controls.splice(0)) await c.stop()
        for (const s of servers.splice(0)) await s.stop()
    })

    describe('允許與停止 PLG-05', () => {

        it('PLG-05 允許 → 連線、配對、附掛、取得授權；停止 → 告知伺服器、解除附掛、關閉連線', async () => {
            const p = genPlugin()
            assert.deepEqual(await p.control.view(), { phase: 'idle', error: '', tabId: null, title: '', server: server.url, hasToken: true, evaluate: false })
            await p.control.allow(7)
            assert.equal(server.isProven, true)
            assert.equal(server.path, '/plugin')
            assert.deepEqual(server.last('prove').info, { browser: 'chrome', version: '1.0', platform: 'win', input: 'native', evaluate: false })
            assert.deepEqual(server.last('grant'), { type: 'grant', url: 'https://example.com/7' })
            const v = await p.control.view()
            assert.deepEqual([v.phase, v.tabId, v.title], ['on', 7, 'title 7'])
            assert.deepEqual(p.phases.map((e) => e.phase), ['connecting', 'on'])
            await p.control.stop()
            await until(() => server.last('end'), 'end')
            assert.deepEqual(server.last('end'), { type: 'end', grant: server.grants[0], reason: 'stopped' })
            assert.equal(p.drivers.of('detach', 7).length, 1)
            const after = await p.control.view()
            assert.deepEqual([after.phase, after.error, after.tabId], ['idle', 'stopped', null])
            await until(() => server.ws.readyState === 3, 'the link closed')
            assert.equal('control' in p.session.data, false)
            assert.deepEqual(p.phases.at(-1), { phase: 'idle', error: 'stopped' }, '徽章與彈出頁隨之更新')
        })

        it('PLG-05 未允許之前不主動連線；同一分頁再按一次允許不做任何事', async () => {
            const p = genPlugin()
            await p.control.restore()
            await sleep(30)
            assert.equal(server.nConnect, 0)
            await p.control.allow(7)
            await p.control.allow(7)
            assert.deepEqual([server.nConnect, server.grants.length, p.drivers.of('attach').length], [1, 1, 1])
        })

        it('PLG-05 瀏覽器自己之錯誤（沒有代碼）→ 說明為該頁不能控制，並解除附掛', async () => {
            const drivers = genDrivers()
            const { create } = drivers
            drivers.create = () => {
                const self = create()
                const { info } = self
                self.info = async () => {
                    const r = await info()
                    if (r.url !== '') throw new Error('No tab with given id')
                    return r
                }
                return self
            }
            const p = genPlugin({ from: { drivers, local: genStore({ server: server.url, token: CODE }), session: genStore() } })
            await p.control.allow(7)
            const v = await p.control.view()
            assert.deepEqual([v.phase, v.error, drivers.of('detach', 7).length], ['idle', 'page', 1])
        })

        it('PLG-05 改允許另一個分頁 → 前一個解除，新的接手，連線沿用', async () => {
            const p = genPlugin()
            await p.control.allow(7)
            await p.control.allow(8)
            const v = await p.control.view()
            assert.deepEqual([v.phase, v.tabId, v.error], ['on', 8, ''])
            assert.deepEqual([server.nConnect, server.grants.length, p.drivers.of('detach', 7).length, p.drivers.of('detach', 8).length], [1, 2, 1, 0])
            assert.equal(p.drivers.of('closeTab').length, 0, '使用者之分頁不關')
        })

        it('PLG-05 失敗之說明：連不上、配對碼不符、對方已換、版本不符、不是本服務、不能控制之頁面、伺服器拒絕、沒有配對碼', async () => {
            const allow = async (p) => {
                await p.control.allow(7)
                const v = await p.control.view()
                assert.deepEqual([v.phase, v.tabId, 'control' in p.session.data], ['idle', null, false])
                return v.error
            }
            const closed = await start()
            await closed.stop()
            assert.equal(await allow(genPlugin({ url: closed.url })), 'connect')
            assert.equal(await allow(genPlugin({ url: (await start({ mode: 'bad' })).url })), 'pairing')
            const replaced = (await start({ mode: 'bad' })).url
            assert.equal(await allow(genPlugin({ url: replaced, local: { pairedWith: replaced } })), 'peer', '曾配對成功之位址')
            assert.equal(await allow(genPlugin({ url: (await start({ mode: 'version' })).url })), 'protocol')
            assert.equal(await allow(genPlugin({ url: (await start({ mode: 'other' })).url })), 'peer')
            assert.equal(await allow(genPlugin({ url: (await start({ mode: 'mute' })).url, limits: { msPair: 50 } })), 'connect')
            const page = genPlugin()
            page.drivers.fails.attach = new Error('Cannot access a chrome:// URL')
            assert.equal(await allow(page), 'page')
            const refused = await start()
            refused.isGranting = false
            const r = genPlugin({ url: refused.url })
            assert.equal(await allow(r), 'connect')
            assert.equal(r.drivers.of('detach', 7).length, 1, '沒有取得授權者解除附掛')
            assert.equal(await allow(genPlugin({ local: { token: '' } })), 'token')
        })

        it('PLG-05 換成另一個分頁失敗者，原分頁維持受控', async () => {
            const p = genPlugin()
            await p.control.allow(7)
            p.drivers.fails.attach = new Error('no')
            await p.control.allow(8)
            const v = await p.control.view()
            assert.deepEqual([v.phase, v.tabId, v.error], ['on', 7, 'page'])
            assert.equal(server.ws.readyState, 1)
            assert.equal((await server.cmd('url')).isOk, true)
        })

        it('PLG-05 殼通知分頁已失去 → 結束並告知伺服器原因；已不受控者之通知不採用', async () => {
            for (const reason of ['cancelled', 'closed', 'crashed', 'unsupported']) {
                const p = genPlugin()
                await p.control.allow(7)
                p.drivers.tabs.get(7).lost(reason)
                await until(() => server.last('end'), 'end')
                assert.equal(server.all.pop().reason, reason)
                assert.equal((await p.phase('idle')).error, reason)
            }
            const p = genPlugin()
            await p.control.allow(7)
            const old = p.drivers.tabs.get(7)
            await p.control.allow(8)
            old.lost('closed')
            old.url('https://example.com/old')
            await sleep(20)
            assert.deepEqual([(await p.control.view()).phase, server.last('end'), server.last('url')], ['on', undefined, undefined])
        })

        it('PLG-05 附掛沒有完成（分頁已崩潰或沒有回應）→ 於時限內失敗並解除，其後之允許照常', async () => {
            const p = genPlugin({ limits: { msPair: 150 } })
            p.drivers.delay.attach = Infinity
            const t = Date.now()
            await p.control.allow(7)
            assert.ok(Date.now() - t < 2000)
            assert.deepEqual([(await p.control.view()).error, p.drivers.of('detach', 7).length, server.grants.length], ['page', 1, 0])

            // 附掛期間即得知分頁已失去者，不等到時限
            const q = genPlugin()
            q.drivers.delay.attach = Infinity
            const allowing = q.control.allow(7)
            await until(() => q.drivers.last, 'attaching')
            q.drivers.last.lost('crashed')
            await allowing
            assert.deepEqual([(await q.control.view()).error, q.drivers.of('detach', 7).length], ['page', 1])
            q.drivers.delay.attach = 0
            await q.control.allow(8)
            assert.equal((await q.control.view()).tabId, 8)
        })

        it('PLG-05 等候授權期間分頁即失去 → 取得後立即結束並告知伺服器原因', async () => {
            server.isAnswering = false
            const p = genPlugin()
            const allowing = p.control.allow(7)
            await until(() => server.last('grant'), 'grant')
            p.drivers.tabs.get(7).lost('closed')
            server.grants.push('cd'.repeat(16))
            server.say({ type: 'granted', grant: 'cd'.repeat(16) })
            await allowing
            await until(() => server.last('end'), 'end')
            assert.deepEqual(server.last('end'), { type: 'end', grant: 'cd'.repeat(16), reason: 'closed' })
            const v = await p.control.view()
            assert.deepEqual([v.phase, v.error, v.tabId], ['idle', 'closed', null])
        })

        it('PLG-05 伺服器告知結束 → 解除並顯示原因；代號不符者不理', async () => {
            for (const reason of ['replaced', 'released', 'stopping']) {
                const p = genPlugin()
                await p.control.allow(7)
                server.say({ type: 'end', grant: 'ab'.repeat(16), reason })
                await sleep(20)
                assert.equal((await p.control.view()).phase, 'on')
                server.say({ type: 'end', grant: server.grants.at(-1), reason })
                assert.equal((await p.phase('idle')).error, reason)
                await until(() => p.drivers.of('detach', 7).length === 1, 'detached')
                assert.equal(server.last('end'), undefined, '伺服器自己結束者不回告')
            }
        })

    })

    describe('不受信任之對方 PLG-03', () => {

        it('PLG-03 假伺服器：只收到協定版本與亂數，收不到配對碼、分頁資訊，所下之指令不執行', async () => {
            for (const mode of ['bad', 'eager', 'other', 'mute', 'version']) {
                const fake = await start({ mode })
                const p = genPlugin({ url: fake.url, limits: { msPair: 100 } })
                await p.control.allow(7)
                await sleep(20)
                assert.equal(fake.raw.length, 1, mode)
                assert.deepEqual(Object.keys(fake.all[0]).sort(), ['nonce', 'protocol', 'type'], mode)
                assert.equal(fake.raw.join('').includes(CODE), false, mode)
                assert.deepEqual(p.drivers.log.map((e) => e[0]), [], `${mode}：沒有附掛、沒有執行`)
            }
        })

        it('PLG-03 配對後收到不合格式之訊息 → 關閉連線，不執行', async () => {
            const p = genPlugin()
            await p.control.allow(7)
            const n = p.drivers.log.length
            server.say({ type: 'cmd', id: 1, grant: server.grants[0], op: 'attach', args: {}, ms: 1000 })
            await until(() => server.nConnect === 2, 'closed, then connected again')
            assert.equal(p.drivers.log.length, n)
            assert.equal((await p.phase('on')).tabId, 7, '以原代號續行')
        })

    })

    describe('指令 PLG-07、PLG-08', () => {

        it('PLG-07 各指令交給殼執行，結果原樣送回', async () => {
            const p = genPlugin({ local: { evaluate: true } })
            await p.control.allow(7)
            assert.deepEqual((await server.cmd('url')).value, { url: 'https://example.com/7' })
            assert.deepEqual((await server.cmd('navigate', { url: 'https://example.com/x' })).value, { url: 'https://example.com/x' })
            assert.deepEqual((await server.cmd('screenshot')).value, { data: PNG_1x1 })
            assert.deepEqual((await server.cmd('evaluate', { script: '1+1' })).value, { value: '1+1' })
            const r = await server.cmd('input', { events: [{ ...MOUSE, type: 'down' }, { ...MOUSE, type: 'up', buttons: 0 }, { ...KEY, type: 'down' }, { ...KEY, type: 'up' }, { kind: 'text', text: '中' }, { kind: 'wheel', x: 1, y: 2, dx: 3, dy: 4, modifiers: 0 }] })
            assert.deepEqual(r.value, {})
            assert.deepEqual(p.drivers.log.slice(-6).map(([name, , a]) => [name, a.type ?? a.dx ?? a]), [['mouse', 'down'], ['mouse', 'up'], ['key', 'down'], ['key', 'up'], ['insertText', '中'], ['wheel', 3]])
        })

        it('PLG-07 代號不符、參數不合、不接受之網址 → 不執行，回固定代碼', async () => {
            const p = genPlugin()
            await p.control.allow(7)
            const n = p.drivers.log.length
            const codeOf = async (...args) => (await server.cmd(...args)).code
            assert.equal(await codeOf('url', {}, { grant: 'ab'.repeat(16) }), 'NO_GRANT')
            assert.equal(await codeOf('url', { a: 1 }), 'BAD_COMMAND')
            assert.equal(await codeOf('input', { events: [{ ...MOUSE, type: 'down', x: 1e9 }] }), 'BAD_COMMAND')
            assert.equal(await codeOf('navigate', { url: 'chrome://settings' }), 'BAD_URL')
            assert.equal(await codeOf('navigate', { url: 'file:///etc/hostname' }), 'BAD_URL')
            p.drivers.isFileOk = true
            assert.equal(p.drivers.log.length, n)
            assert.equal(await codeOf('navigate', { url: 'file:///etc/hostname' }), undefined, '瀏覽器允許存取檔案者放行')
        })

        it('PLG-07 可開啟之網址：http、https、about:blank；file 依瀏覽器之設定；其餘與不成網址者不開', () => {
            for (const isFileOk of [false, true]) {
                for (const url of ['http://a.example/', 'https://a.example/', 'HTTP://A.EXAMPLE', 'about:blank']) assert.equal(isUrlOk(url, isFileOk), true, url)
                assert.equal(isUrlOk('file:///a', isFileOk), isFileOk)
                for (const url of ['', 'a', 'http://', 'about:config', 'about:blank#a', 'chrome://settings', 'javascript:1', 'data:text/html,a', 'view-source:http://a.example/']) assert.equal(isUrlOk(url, isFileOk), false, url)
            }
        })

        it('PLG-07 已放開之鍵與滑鼠鍵，結束控制時不再放開一次', async () => {
            const p = genPlugin()
            await p.control.allow(7)
            await server.cmd('input', { events: [{ ...KEY, type: 'down' }, { ...KEY, type: 'up', text: '' }, { ...MOUSE, type: 'down' }, { ...MOUSE, type: 'up' }] })
            await p.control.stop()
            assert.deepEqual([p.drivers.of('key').length, p.drivers.of('mouse').length], [2, 2])
        })

        it('PLG-07 殼之失敗：表上之代碼與文字照送，其餘一律 FAILED 而不附原文', async () => {
            const p = genPlugin()
            await p.control.allow(7)
            p.drivers.fails.navigate = genFail('NET', 'net::ERR_FAILED')
            const { id, ...a } = await server.cmd('navigate', { url: 'https://example.com/' })
            assert.deepEqual(a, { type: 'result', isOk: false, code: 'NET', text: 'net::ERR_FAILED' })
            p.drivers.fails.navigate = new Error('private words of the browser')
            const b = await server.cmd('navigate', { url: 'https://example.com/' })
            assert.deepEqual([b.code, 'text' in b], ['FAILED', false])
            assert.equal(server.raw.join('').includes('private words'), false)
        })

        it('PLG-04 結果過大 → TOO_LARGE，不送出；上限內者送出', async () => {
            const p = genPlugin({ limits: { bytesResult: 2000 }, local: { evaluate: true } })
            await p.control.allow(7)
            assert.equal((await server.cmd('evaluate', { script: 'x'.repeat(1800) })).isOk, true)
            assert.equal((await server.cmd('evaluate', { script: 'x'.repeat(2000) })).code, 'TOO_LARGE')
            assert.equal((await server.cmd('evaluate', { script: '中'.repeat(700) })).code, 'TOO_LARGE', '以位元組計')
            assert.ok(Math.max(...server.raw.map((s) => s.length)) < 2000)
        })

        it('PLG-08 執行程式碼：使用者沒有勾選者不執行；勾選後立即生效並告知伺服器，取消亦同', async () => {
            const p = genPlugin()
            await p.control.allow(7)
            assert.equal((await server.cmd('evaluate', { script: '1' })).code, 'EVALUATE_OFF')
            assert.equal(p.drivers.of('evaluate').length, 0)
            await p.control.save({ evaluate: true })
            await until(() => server.last('setting')?.evaluate === true, 'setting')
            assert.equal((await server.cmd('evaluate', { script: '1' })).isOk, true)
            await p.control.save({ evaluate: 'yes' })
            assert.equal((await server.cmd('evaluate', { script: '1' })).code, 'EVALUATE_OFF', '只有 true 才算勾選')
        })

        it('PLG-04 逾時 → 立即回 TIMEOUT，其後之事件不再送出，按住者放開；下一則指令照常', async () => {
            const p = genPlugin()
            await p.control.allow(7)
            p.drivers.delay.key = 40
            const r = await server.cmd('input', { events: Array.from({ length: 20 }, () => ({ ...KEY, type: 'down' })) }, { ms: 100 })
            assert.equal(r.code, 'TIMEOUT')
            await until(() => p.drivers.of('key').at(-1)[2].type === 'up', 'released')
            const n = p.drivers.of('key').length
            assert.ok(n < 8, String(n))
            await sleep(100)
            assert.equal(p.drivers.of('key').length, n)
            p.drivers.delay.key = 0
            assert.equal((await server.cmd('input', { events: [{ ...KEY, type: 'down' }] })).isOk, true)
        })

        it('PLG-07 兩則輸入同時到達 → 依序執行，不交錯', async () => {
            const p = genPlugin()
            await p.control.allow(7)
            p.drivers.delay.insertText = 5
            await Promise.all(['a', 'b'].map((t) => server.cmd('input', { events: Array.from({ length: 5 }, () => ({ kind: 'text', text: t })) })))
            assert.equal(p.drivers.of('insertText').map((e) => e[2]).join(''), 'aaaaabbbbb')
        })

        it('PLG-07 中途失敗 → 放開已按下者；伺服器隨後之補做不使頁面多收到一次；同一鍵按兩次者放開兩次', async () => {
            const p = genPlugin()
            await p.control.allow(7)
            await server.cmd('input', { events: [{ ...KEY, type: 'down' }, { ...MOUSE, type: 'down' }] })
            p.drivers.fails.insertText = new Error('x')
            assert.equal((await server.cmd('input', { events: [{ kind: 'text', text: 'a' }] })).code, 'FAILED')
            const ups = () => [...p.drivers.of('key'), ...p.drivers.of('mouse')].filter((e) => e[2].type === 'up').length
            assert.equal(ups(), 2)
            await server.cmd('input', { events: [{ ...KEY, type: 'up' }, { ...MOUSE, type: 'up', buttons: 0 }] })
            assert.equal(ups(), 2, '已放開者不再送')
            const at = p.drivers.of('key').length
            await server.cmd('input', { events: [{ ...KEY, type: 'down' }, { ...KEY, type: 'down', isRepeat: true }, { ...KEY, type: 'up' }, { ...KEY, type: 'up' }] })
            assert.deepEqual(p.drivers.of('key').slice(at).map((e) => e[2].type), ['down', 'down', 'up', 'up'])
        })

    })

    describe('結束前之放開 PLG-05', () => {

        it('PLG-05 打字途中停止：其後之事件不送出，按住之鍵與滑鼠鍵先放開再解除附掛', async () => {
            const p = genPlugin()
            await p.control.allow(7)
            await server.cmd('input', { events: [{ ...KEY, type: 'down' }, { ...MOUSE, type: 'down' }, { ...MOUSE, type: 'down', button: 'right', buttons: 3 }] })
            p.drivers.delay.insertText = 20
            server.say({ type: 'cmd', id: 999, grant: server.grants[0], op: 'input', args: { events: Array.from({ length: 50 }, () => ({ kind: 'text', text: 'a' })) }, ms: 5000 })
            await until(() => p.drivers.of('insertText').length >= 2, 'typing')
            await p.control.stop()
            const names = p.drivers.log.map((e) => e[0])
            const n = names.filter((v) => v === 'insertText').length
            assert.ok(n < 50)
            await sleep(60)
            assert.equal(p.drivers.of('insertText').length, n)
            const tail = p.drivers.log.slice(names.lastIndexOf('insertText') + 1)
            assert.deepEqual(tail.map(([name, , a]) => (a ? `${name}:${a.type}:${a.button || a.code}:${a.buttons ?? ''}` : name)), ['key:up:ShiftLeft:', 'mouse:up:left:2', 'mouse:up:right:0', 'detach'])
            assert.deepEqual(p.drivers.of('mouse').at(-1)[2], { type: 'up', x: 5, y: 6, button: 'right', buttons: 0, clickCount: 1, modifiers: 0 }, '於最後之位置放開')
            assert.deepEqual(p.drivers.of('key').at(-1)[2], { type: 'up', key: 'Shift', code: 'ShiftLeft', keyCode: 16, location: 1, text: '', modifiers: 0, isRepeat: false, commands: [] })
        })

        it('PLG-05 殼之放開失敗不影響其餘與解除', async () => {
            const p = genPlugin()
            await p.control.allow(7)
            await server.cmd('input', { events: [{ ...KEY, type: 'down' }, { ...MOUSE, type: 'down' }] })
            p.drivers.fails.key = new Error('x')
            await p.control.stop()
            assert.deepEqual([p.drivers.of('mouse').at(-1)[2].type, p.drivers.of('detach').length], ['up', 1])
        })

    })

    describe('取代與結束 PLG-09', () => {

        it('PLG-09 replace：另開一頁接手，代號換新，原分頁（使用者所開）解除而不關；下一次 replace 關掉伺服器所開者', async () => {
            const p = genPlugin()
            await p.control.allow(7)
            const first = server.grants[0]
            const next = 'cd'.repeat(16)
            assert.deepEqual((await server.cmd('replace', { next })).value, { url: 'https://example.com/101' })
            await until(() => p.drivers.of('detach', 7).length === 1, 'released')
            assert.equal(p.drivers.of('closeTab').length, 0)
            assert.equal((await server.cmd('url', {}, { grant: first })).code, 'NO_GRANT')
            assert.deepEqual((await server.cmd('url', {}, { grant: next })).value, { url: 'https://example.com/101' })
            assert.equal((await p.control.view()).title, 'title 101', '彈出頁所示為新受控分頁')
            assert.deepEqual(p.session.data.control, { id: next, tabId: 101, isOpened: true, msLostAt: 0 })
            await server.cmd('replace', { next: 'ef'.repeat(16) }, { grant: next })
            await until(() => p.drivers.of('closeTab').length === 1, 'closed')
            assert.equal(p.drivers.of('closeTab')[0][2], 101)
        })

        it('PLG-09 伺服器所開之分頁，由使用者停止者只解除而不關', async () => {
            const p = genPlugin()
            await p.control.allow(7)
            await server.cmd('replace', { next: 'cd'.repeat(16) })
            await p.control.stop()
            assert.deepEqual([p.drivers.of('detach', 101).length, p.drivers.of('closeTab').length], [1, 0])
        })

        it('PLG-09 replace 附掛失敗、到期 → 關掉新分頁，原分頁維持受控', async () => {
            const p = genPlugin()
            await p.control.allow(7)
            p.drivers.fails.attach = new Error('x')
            assert.equal((await server.cmd('replace', { next: 'cd'.repeat(16) })).code, 'FAILED')
            assert.deepEqual(p.drivers.of('closeTab').map((e) => e[2]), [101])
            delete p.drivers.fails.attach
            p.drivers.delay.openTab = 60
            assert.equal((await server.cmd('replace', { next: 'cd'.repeat(16) }, { ms: 20 })).code, 'TIMEOUT')
            await until(() => p.drivers.of('closeTab').length === 2, 'closed')
            assert.deepEqual([(await p.control.view()).tabId, (await server.cmd('url')).isOk], [7, true])
            assert.equal(p.drivers.of('detach', 102).length, 1)
        })

        it('PLG-09 replace 剛附掛完成即失去新分頁 → 失敗，原分頁維持受控', async () => {
            const drivers = genDrivers()
            const { create } = drivers
            drivers.create = () => {
                const self = create()
                const { attach } = self
                self.attach = async (id) => {
                    await attach(id)
                    if (id > 100) queueMicrotask(() => self.lost('closed')) // 附掛之結果已定、尚未交還之間
                }
                return self
            }
            const p = genPlugin({ from: { drivers, local: genStore({ server: server.url, token: CODE }), session: genStore() } })
            await p.control.allow(7)
            assert.equal((await server.cmd('replace', { next: 'cd'.repeat(16) })).code, 'FAILED')
            assert.deepEqual([(await p.control.view()).tabId, p.drivers.of('closeTab').map((e) => e[2])], [7, [101]])
        })

        it('PLG-09 close 之回覆在解除、關閉分頁與清除保存之授權皆完成之後', async () => {
            const p = genPlugin()
            await p.control.allow(7)
            await server.cmd('replace', { next: 'cd'.repeat(16) })
            await until(() => p.drivers.of('detach', 7).length === 1, 'released')
            const { remove } = p.session
            const steps = []
            p.session.remove = async (k) => {
                await sleep(100) // 長於解除與關閉分頁：沒有等儲存者，回覆時尚未寫完
                await remove(k)
                steps.push('removed')
            }
            p.drivers.delay.detach = 20
            await server.cmd('close', {}, { grant: 'cd'.repeat(16) })
            assert.deepEqual([steps, p.drivers.of('closeTab').map((e) => e[2])], [['removed'], [101]])
            assert.ok(p.drivers.log.findIndex((e) => e[0] === 'detach' && e[1] === 101) >= 0)
        })

        it('PLG-09 close：放開、解除、回覆後關閉連線；伺服器所開之分頁一併關閉，使用者之分頁不關', async () => {
            const p = genPlugin()
            await p.control.allow(7)
            await server.cmd('replace', { next: 'cd'.repeat(16) })
            assert.equal((await server.cmd('close', {}, { grant: 'cd'.repeat(16) })).isOk, true)
            assert.deepEqual(p.drivers.of('closeTab').map((e) => e[2]), [101])
            assert.equal((await p.phase('idle')).error, 'released')
            await until(() => server.ws.readyState === 3, 'the link closed')
            const q = genPlugin()
            await q.control.allow(8)
            await server.cmd('close')
            assert.deepEqual([q.drivers.of('detach', 8).length, q.drivers.of('closeTab').length], [1, 0])
        })

    })

    describe('中斷與續行 PLG-06', () => {

        it('PLG-06 中斷 → 放開按住者、進行中之輸入停止；重連後以原代號續行，不重送', async () => {
            const p = genPlugin()
            await p.control.allow(7)
            await server.cmd('input', { events: [{ ...KEY, type: 'down' }] })
            p.drivers.delay.insertText = 10
            server.say({ type: 'cmd', id: 999, grant: server.grants[0], op: 'input', args: { events: Array.from({ length: 50 }, () => ({ kind: 'text', text: 'a' })) }, ms: 5000 })
            await until(() => p.drivers.of('insertText').length >= 2, 'typing')
            server.ws.terminate()
            await until(() => server.last('resume'), 'resume')
            assert.deepEqual(server.last('resume'), { type: 'resume', grant: server.grants[0], url: 'https://example.com/7' })
            await p.phase('on')
            const n = p.drivers.of('insertText').length
            assert.ok(n < 50)
            await sleep(40)
            assert.equal(p.drivers.of('insertText').length, n)
            assert.equal(p.drivers.of('key').at(-1)[2].type, 'up')
            assert.deepEqual([p.drivers.of('attach').length, p.drivers.of('detach').length, server.seen('grant').length], [1, 0, 1], '附掛不中斷，不重新允許')
            assert.equal((await server.cmd('url')).isOk, true)
        })

        it('PLG-06 中斷滿時限 → 自行結束並解除附掛，說明須重新允許', async () => {
            const p = genPlugin({ limits: { msLost: 80 } })
            await p.control.allow(7)
            await server.stop()
            assert.equal((await p.phase('lost')).tabId, 7)
            assert.equal(p.drivers.of('detach').length, 0)
            const v = await p.phase('idle')
            assert.deepEqual([v.error, v.tabId, p.drivers.of('detach', 7).length], ['lost', null, 1])
        })

        it('PLG-06 伺服器重新啟動（不認得代號）→ 續行被拒即結束', async () => {
            const p = genPlugin()
            await p.control.allow(7)
            await server.stop()
            const again = await start({ port: server.port })
            const v = await p.phase('idle')
            assert.deepEqual([v.error, again.seen('resume').length, again.seen('grant').length], ['refused', 1, 0])
            assert.equal(p.drivers.of('detach', 7).length, 1)
        })

        it('PLG-06 中斷期間按停止、再按允許 → 即時生效', async () => {
            const p = genPlugin()
            await p.control.allow(7)
            await server.stop()
            await p.phase('lost')
            await p.control.stop()
            assert.equal((await p.control.view()).error, 'stopped')
            await p.control.allow(7)
            assert.equal((await p.control.view()).error, 'connect')
            const again = await start({ port: server.port })
            await p.control.allow(7)
            assert.deepEqual([(await p.control.view()).phase, again.grants.length], ['on', 1])
        })

        it('PLG-06 中斷期間改允許另一個分頁而失敗 → 原分頁仍為中斷，隨即以原代號續行', async () => {
            const p = genPlugin({ limits: { msRetry: 60000 } })
            await p.control.allow(7)
            server.ws.terminate()
            await p.phase('lost')
            p.drivers.fails.attach = new Error('Cannot access a chrome:// URL')
            await p.control.allow(8)
            const v = await p.control.view()
            assert.deepEqual([v.phase, v.error, v.tabId], ['lost', 'page', 7])
            await until(() => server.last('resume'), 'resume')
            assert.equal(server.last('resume').grant, server.grants[0])
            await p.phase('on')
            assert.equal((await server.cmd('url')).isOk, true)
            assert.deepEqual([server.seen('grant').length, p.drivers.of('detach', 7).length], [1, 0])
        })

        it('PLG-06 等候續行之答覆逾時 → 關閉連線再試', async () => {
            const p = genPlugin({ limits: { msPair: 60 } })
            await p.control.allow(7)
            server.isAnswering = false
            server.ws.terminate()
            await until(() => server.seen('resume').length >= 2, 'tried again')
            server.isAnswering = true
            await p.phase('on')
        })

        it('PLG-06 久未收到任何訊息 → 視為中斷', async () => {
            const p = genPlugin({ limits: { msSilent: 60 } })
            await p.control.allow(7)
            await until(() => server.nConnect >= 2, 'connected again')
            await p.control.stop()
        })

        it('PLG-06 收到 ping → 先呼叫保活再回 pong；保活失敗仍回', async () => {
            const p = genPlugin()
            await p.control.allow(7)
            server.say({ type: 'ping' })
            await until(() => server.last('pong'), 'pong')
            assert.equal(p.nAlive, 1)
        })

        it('PLG-06 背景程式被收掉後再起 → 由保存之代號重新附掛並續行；分頁已不在者結束', async () => {
            const p = genPlugin()
            await p.control.allow(7)
            await server.cmd('replace', { next: 'cd'.repeat(16) })
            server.grants.push('cd'.repeat(16))
            const q = genPlugin({ from: p })
            await q.control.restore()
            const v = await q.control.view()
            assert.deepEqual([v.phase, v.tabId], ['on', 101])
            assert.deepEqual(server.last('resume').grant, 'cd'.repeat(16))
            await server.cmd('close', {}, { grant: 'cd'.repeat(16) })
            assert.ok(q.drivers.of('closeTab').some((e) => e[2] === 101), '記得是伺服器所開之分頁')

            p.session.data.control = { id: 'ab'.repeat(16), tabId: 9, isOpened: false, msLostAt: 0 }
            p.drivers.fails.attach = new Error('No tab with given id')
            const r = genPlugin({ from: p })
            await r.control.restore()
            const w = await r.control.view()
            assert.deepEqual([w.phase, w.error, 'control' in r.session.data], ['idle', 'closed', false])
        })

        it('PLG-06 再起時中斷已滿時限者結束，不續行', async () => {
            const p = genPlugin()
            p.session.data.control = { id: 'ab'.repeat(16), tabId: 7, isOpened: false, msLostAt: Date.now() - 61000 }
            await p.control.restore()
            assert.deepEqual([(await p.control.view()).error, server.nConnect, p.drivers.of('detach', 7).length], ['lost', 0, 1])
        })

    })

    describe('設定 PLG-11', () => {

        it('PLG-11 儲存：位址正規化；不合格者不存；配對碼不交給彈出頁', async () => {
            const p = genPlugin({ local: { server: undefined, token: undefined } })
            delete p.local.data.server
            delete p.local.data.token
            assert.deepEqual(await p.control.view(), { phase: 'idle', error: '', tabId: null, title: '', server: 'http://127.0.0.1:7000', hasToken: false, evaluate: false })
            await p.control.save({ server: ' HTTP://127.0.0.1:7001/ ', token: CODE })
            assert.deepEqual(p.local.data, { server: 'http://127.0.0.1:7001', token: CODE, pairedWith: '' })
            await assert.rejects(p.control.save({ server: 'x' }), { code: 'server' })
            await assert.rejects(p.control.save({ token: 'short' }), { code: 'token' })
            await assert.rejects(p.control.save({ server: 'http://127.0.0.1:7002', token: 'short' }), { code: 'token' })
            assert.equal(p.local.data.server, 'http://127.0.0.1:7001')
            assert.equal(JSON.stringify(await p.control.view()).includes(CODE), false)
        })

        it('PLG-11 儲存：寫入完成才算完成，寫入失敗者告知', async () => {
            const p = genPlugin()
            const { set } = p.local
            p.local.set = async (o) => {
                await sleep(20)
                await set(o)
            }
            await p.control.save({ server: 'http://127.0.0.1:7003' })
            assert.equal(p.local.data.server, 'http://127.0.0.1:7003')
            p.local.set = async () => {
                throw new Error('no space')
            }
            await assert.rejects(p.control.save({ server: 'http://127.0.0.1:7004' }), /no space/)
        })

        it('PLG-11 配對成功即記下該位址；其後同一位址之對方證明不符，說明為對方已換', async () => {
            const p = genPlugin()
            await p.control.allow(7)
            assert.equal(p.local.data.pairedWith, server.url)
            await p.control.stop()
            server.mode = 'bad'
            await p.control.allow(7)
            assert.equal((await p.control.view()).error, 'peer')
        })

        it('PLG-11 網址過長者截短後送出，仍合於協定', async () => {
            const p = genPlugin({ limits: { charsUrl: 20 } })
            await p.control.allow(7)
            p.drivers.tabs.get(7).url(`https://example.com/${'x'.repeat(100)}`)
            await until(() => server.last('url'), 'url')
            assert.equal(server.last('url').url, 'https://example.com/')
        })

    })

    it('PLG-04 關閉代碼：版本不符 4001、證明不符 4002、不合格式 4004、不再需要 4007', async () => {
        const codeOf = async (mode) => {
            const s = await start({ mode })
            const p = genPlugin({ url: s.url })
            await p.control.allow(7)
            if (mode === 'good') await p.control.stop()
            await until(() => s.codes.length > 0, 'closed')
            return s.codes[0]
        }
        assert.deepEqual([await codeOf('version'), await codeOf('bad'), await codeOf('other'), await codeOf('good')], [CLOSE.PROTOCOL, CLOSE.PAIRING, CLOSE.BAD_MESSAGE, CLOSE.DONE])
    })

})
