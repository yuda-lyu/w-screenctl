// 外掛驅動之伺服器端（規則帳本 PLG-04、PLG-05、PLG-06、PLG-09）：以假連線與短時限驗管理器，以真連線與短時限驗保活
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { inspect } from 'node:util'
import createPluginManager from '../src/pluginManager.mjs'
import createPluginLink from '../src/pluginLink.mjs'
import { LIMITS, CLOSE } from '../src/plugin/core/protocol.js'
import { buildPluginEntry } from '../src/auditLog.mjs'
import failInfo, { isScriptError } from '../src/util/failInfo.mjs'
import { resolveDriver, resolveSecurity, defaultPluginTokenFile, defaultTokenFile } from '../src/security.mjs'
import { openPeer, pairPeer } from './tools/pluginPeer.mjs'

const CODE = 'pairing-code-0123456789'
const INFO = { browser: 'edge', version: '140.0', platform: 'win', input: 'native', evaluate: true }
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const codeOf = (p) => p.then(() => 'ok', (err) => failInfo(err).code)

// 假連線：訊息存於 sent，answers[op] 為自動回覆
function genLink() {
    const peers = []
    let hooks = null
    const link = {
        isStopped: false,
        peers: () => peers,
        on: (v) => {
            hooks = v
        },
        stop: () => {
            hooks.onStop()
            link.isStopped = true
        },
    }
    const genPeer = (answers = {}) => {
        const peer = {
            ip: '127.0.0.1',
            info: { ...INFO },
            sent: [],
            closed: null,
            send: (msg) => {
                peer.sent.push(msg)
                const answer = msg.type === 'cmd' ? answers[msg.op] : undefined
                if (answer !== undefined) setImmediate(() => peer.say({ type: 'result', id: msg.id, ...(answer.isOk === false ? answer : { isOk: true, value: answer }) }))
            },
            close: (code) => {
                peer.closed = code
                peer.leave()
            },
            leave: () => {
                const i = peers.indexOf(peer)
                if (i < 0) return
                peers.splice(i, 1)
                hooks.onClose(peer)
            },
            say: (msg) => hooks.onMessage(peer, msg),
            last: (type) => peer.sent.filter((m) => m.type === type).at(-1),
            allow: (url = 'https://example.com/') => {
                peer.say({ type: 'grant', url })
                return peer.last('granted').grant
            },
        }
        peers.push(peer)
        return peer
    }
    return { link, genPeer }
}

function genManager(limits = {}) {
    const records = []
    const logs = []
    const { link, genPeer } = genLink()
    const manager = createPluginManager({ link, record: (event, o) => records.push([event, o.ok, o.code]), funLog: (...a) => logs.push(a), limits: { ...LIMITS, ...limits } })
    return { manager, link, genPeer, records, logs }
}

// 本行程未清除之計時器數
const countTimers = () => process.getActiveResourcesInfo().filter((v) => v === 'Timeout').length

describe('unit-pluginManager：外掛驅動之伺服器端', () => {

    describe('中斷與續行 PLG-06', () => {

        it('PLG-06 中斷逾時限 → 該次授權結束：其後之 open 改為須由使用者允許，續行被拒', async () => {
            const { manager, genPeer, records } = genManager({ msLost: 60 })
            const a = genPeer()
            const grant = a.allow()
            assert.equal(manager.isOpen(), true)
            a.leave()
            assert.equal(manager.isOpen(), false)
            assert.equal(manager.snapshot().lastError, 'the browser extension is disconnected')
            assert.equal(failInfo(await manager.open({}).catch((e) => e)).retry, 'after_1s', '中斷期間可再試')
            await sleep(120)
            assert.equal(failInfo(await manager.open({}).catch((e) => e)).retry, 'never')
            assert.equal(manager.snapshot().lastError, 'the browser extension is disconnected')
            const b = genPeer()
            b.say({ type: 'resume', grant, url: '' })
            assert.ok(b.last('refused') && !b.last('granted'))
            assert.deepEqual(records, [['grant', true, undefined], ['end', true, 'LOST']])
        })

        it('PLG-06 時限內續行 → 同一授權恢復，createdAt 不變；原計時不再使其結束', async () => {
            const { manager, genPeer } = genManager({ msLost: 80 })
            const a = genPeer()
            const grant = a.allow('https://example.com/a')
            const { createdAt } = manager.snapshot()
            a.leave()
            const b = genPeer()
            b.say({ type: 'resume', grant, url: 'https://example.com/b' })
            assert.equal(b.last('granted').grant, grant)
            await sleep(140)
            const s = manager.snapshot()
            assert.deepEqual([s.state, s.url, s.createdAt, s.lastError], ['open', 'https://example.com/b', createdAt, undefined])
        })

        it('PLG-06 預設之時限內一直可續行；等候之計時不使行程無法結束', async () => {
            const { manager, genPeer } = genManager()
            const a = genPeer()
            const grant = a.allow()
            const real = globalThis.setTimeout
            const timers = []
            globalThis.setTimeout = (fn, ms, ...rest) => {
                const t = real(fn, ms, ...rest)
                timers.push([ms, t])
                return t
            }
            try {
                a.leave()
            }
            finally {
                globalThis.setTimeout = real
            }
            assert.deepEqual(timers.map(([ms, t]) => [ms, t.hasRef()]), [[LIMITS.msLost, false]])
            await sleep(20)
            const b = genPeer()
            b.say({ type: 'resume', grant, url: '' })
            assert.equal(b.last('granted')?.grant, grant)
            assert.equal(manager.isOpen(), true)
        })

        it('PLG-06 伺服器尚未得知中斷即由新連線續行 → 關閉舊連線，舊連線上執行中之指令立即失敗；同一連線再續行者不關閉', async () => {
            const { manager, genPeer } = genManager()
            const a = genPeer()
            const grant = a.allow()
            a.close = (code) => { // 真的連線於稍後才通知已關閉
                a.closed = code
            }
            const p = manager.withPage(({ page }) => page.evaluate('1'))
            a.say({ type: 'resume', grant, url: '' })
            assert.equal(a.closed, null)
            assert.equal(await codeOf(p), 'CHROME_NOT_OPEN')
            const q = manager.withPage(({ page }) => page.evaluate('1'))
            const b = genPeer()
            b.say({ type: 'resume', grant, url: 'https://example.com/b' })
            assert.equal(a.closed, CLOSE.SUPERSEDED)
            assert.equal(await codeOf(q), 'CHROME_NOT_OPEN')
            a.leave()
            assert.deepEqual([manager.isOpen(), manager.snapshot().url], [true, 'https://example.com/b'], '舊連線之後才到之關閉不影響')
        })

        it('PLG-06 中斷期間另一個分頁被允許 → 原計時不影響新授權', async () => {
            const { manager, genPeer } = genManager({ msLost: 60 })
            const a = genPeer()
            a.allow()
            a.leave()
            const b = genPeer()
            b.allow('https://example.com/new')
            await sleep(120)
            assert.equal(manager.snapshot().url, 'https://example.com/new')
        })

        it('PLG-06 中斷時執行中之指令立即失敗，其後之步驟不送；續行後先前之操作亦不再送', async () => {
            const { manager, genPeer } = genManager()
            const a = genPeer({ url: { url: 'x' } })
            const grant = a.allow()
            let step = 0
            const op = manager.withPage(async ({ page }) => {
                step = 1
                await page.mouse.move(1, 1).catch(() => {})
                step = 2
                await page.mouse.down()
                step = 3
            })
            a.leave()
            const b = genPeer()
            b.say({ type: 'resume', grant, url: '' })
            assert.equal(await codeOf(op), 'CHROME_NOT_OPEN')
            assert.equal(step, 2)
            assert.equal(a.sent.filter((m) => m.type === 'cmd').length, 1)
            assert.equal(b.sent.filter((m) => m.type === 'cmd').length, 0, '新連線上沒有先前操作之指令')
        })

    })

    describe('授權 PLG-05', () => {

        it('PLG-05 已不是受控分頁者之通知不採用；其結果亦不採用', async () => {
            const { manager, genPeer } = genManager()
            const a = genPeer()
            const first = a.allow('https://example.com/1')
            const b = genPeer()
            b.allow('https://example.com/2')
            assert.deepEqual(a.last('end'), { type: 'end', grant: first, reason: 'replaced' })
            a.say({ type: 'url', grant: first, url: 'https://example.com/x' })
            a.say({ type: 'end', grant: first, reason: 'closed' })
            b.say({ type: 'url', grant: first, url: 'https://example.com/y' })
            assert.deepEqual([manager.snapshot().state, manager.snapshot().url], ['open', 'https://example.com/2'])
            const p = manager.withPage(({ page }) => page.mouse.move(1, 1).then(() => 'moved'))
            await sleep(5)
            const { id } = b.last('cmd')
            a.say({ type: 'result', id, isOk: true, value: {} })
            const early = await Promise.race([p, sleep(30).then(() => 'waiting')])
            assert.equal(early, 'waiting', '他條連線之結果不採用')
            b.say({ type: 'result', id, isOk: true, value: {} })
            assert.equal(await p, 'moved')
            const grant = b.last('granted').grant
            b.say({ type: 'end', grant, reason: 'closed' })
            b.say({ type: 'url', grant, url: 'https://example.com/z' })
            b.say({ type: 'end', grant, reason: 'stopped' })
            assert.equal(manager.snapshot().lastError, 'the controlled tab was closed', '已結束者之通知不採用')
        })

        it('PLG-05 每則指令帶當時之代號與時限；換授權後原操作不送到新分頁', async () => {
            const { manager, genPeer } = genManager()
            const a = genPeer({ input: {} })
            const first = a.allow()
            const second = genPeer({ input: {} })
            const p = manager.withPage(async ({ page }) => {
                await page.mouse.move(1, 1)
                second.allow()
                await page.mouse.down()
            })
            assert.equal(await codeOf(p), 'CHROME_NOT_OPEN')
            assert.deepEqual(a.sent.filter((m) => m.type === 'cmd').map((m) => m.grant), [first])
            assert.ok(Number.isInteger(a.last('cmd').ms) && a.last('cmd').ms >= 1)
            assert.match(first, /^[0-9a-f]{32}$/)
            assert.equal(second.sent.filter((m) => m.type === 'cmd').length, 0)
        })

        it('PLG-05 同時執行之指令各有編號：結果依編號交回，不依到達之次序', async () => {
            const { manager, genPeer } = genManager()
            const a = genPeer()
            a.allow()
            const ps = ['1', '2'].map((script) => manager.withPage(({ page }) => page.evaluate(script)))
            const cmds = a.sent.filter((m) => m.type === 'cmd')
            assert.deepEqual(cmds.map((m) => [m.id, m.args.script]), [[1, '1'], [2, '2']])
            for (const m of [...cmds].reverse()) a.say({ type: 'result', id: m.id, isOk: true, value: { value: `r${m.args.script}` } })
            assert.deepEqual(await Promise.all(ps), ['r1', 'r2'])
        })

        it('PLG-05 指令完成、失敗、中斷，以及控制結束後，不留下計時器', async () => {
            const { manager, genPeer } = genManager()
            const a = genPeer({ url: { url: 'https://example.com/' }, screenshot: { isOk: false, code: 'FAILED' } })
            a.allow()
            await null // 測試框架於收到本案之 Promise 後才設本案之時限
            const n = countTimers()
            await manager.open({})
            assert.equal(countTimers(), n, '完成')
            await assert.rejects(manager.withPage(({ page }) => page.screenshot()))
            assert.equal(countTimers(), n, '失敗')
            const p = manager.withPage(({ page }) => page.evaluate('1'))
            assert.equal(countTimers(), n + 1, '對照：執行中者有計時器')
            a.leave()
            assert.equal(await codeOf(p), 'CHROME_NOT_OPEN')
            assert.equal(countTimers(), n, '中斷（等候續行之時限不阻止行程結束，不在計數內）')
            const b = genPeer()
            const grant = b.allow()
            const q = manager.withPage(({ page }) => page.evaluate('2'))
            assert.equal(countTimers(), n + 1, '對照：執行中者有計時器')
            b.say({ type: 'end', grant, reason: 'stopped' })
            assert.equal(await codeOf(q), 'CHROME_NOT_OPEN')
            assert.equal(countTimers(), n, '控制結束')
        })

        it('PLG-05 外掛告知之每一種結束原因各有固定之 lastError，且各不相同', () => {
            const texts = ['stopped', 'cancelled', 'closed', 'crashed', 'unsupported'].map((reason) => {
                const { manager, genPeer, records } = genManager()
                const a = genPeer()
                a.say({ type: 'end', grant: a.allow(), reason })
                assert.deepEqual(records.at(-1), ['end', true, reason.toUpperCase()])
                const s = manager.snapshot()
                assert.equal(s.state, 'closed')
                return s.lastError
            })
            assert.deepEqual(texts, ['control was stopped in the browser extension', 'debugging was cancelled in the browser', 'the controlled tab was closed', 'the controlled tab crashed', 'the controlled tab went to a page that cannot be controlled'])
        })

        it('PLG-05 停止後：不再受理允許與續行', async () => {
            const { manager, link, genPeer } = genManager()
            const a = genPeer()
            const grant = a.allow()
            assert.deepEqual(await manager.shutdown(), { shutdown: true }, '同 ChromeManager')
            assert.deepEqual([a.last('end').reason, link.isStopped], ['stopping', true])
            assert.equal(manager.snapshot().lastError, 'the server is stopping')
            const b = genPeer()
            b.say({ type: 'grant', url: '' })
            b.say({ type: 'resume', grant, url: '' })
            assert.deepEqual(b.sent.map((m) => m.type), ['refused', 'refused'])
            assert.equal(await codeOf(manager.open({})), 'CHROME_NOT_OPEN')
        })

    })

    describe('開啟與結束 PLG-09', () => {

        it('PLG-09 replace 沒有得到結果 → 不知換過去沒有：結束控制並關閉連線', async () => {
            const { manager, genPeer, records } = genManager()
            const a = genPeer()
            a.allow()
            const realSetTimeout = globalThis.setTimeout
            globalThis.setTimeout = (fn, ms, ...rest) => realSetTimeout(fn, ms === 11000 ? 20 : ms, ...rest) // 只縮短本指令之時限
            try {
                assert.equal(await codeOf(manager.open({ mode: 'replace' })), 'TIMEOUT')
            }
            finally {
                globalThis.setTimeout = realSetTimeout
            }
            assert.equal(a.closed, CLOSE.DONE)
            assert.equal(manager.isOpen(), false)
            assert.deepEqual(records.at(-1), ['end', true, 'LOST'])
        })

        it('PLG-09 replace 期間控制已結束 → 不換授權', async () => {
            const { manager, genPeer } = genManager()
            const a = genPeer()
            const first = a.allow()
            const p = manager.open({ mode: 'replace' })
            await sleep(5)
            a.say({ type: 'end', grant: first, reason: 'stopped' })
            assert.equal(await codeOf(p), 'CHROME_NOT_OPEN')
            assert.equal(manager.isOpen(), false)
            assert.equal(manager.snapshot().lastError, 'control was stopped in the browser extension')
        })

        it('PLG-09 replace 換授權後，前一個授權執行中之指令立即失敗', async () => {
            const { manager, genPeer } = genManager()
            const a = genPeer({ replace: { url: 'about:blank' } })
            a.allow()
            const p = manager.withPage(({ page }) => page.evaluate('1'))
            const r = await manager.open({ mode: 'replace' })
            assert.deepEqual([r.state, r.url, r.reused], ['open', 'about:blank', false])
            assert.equal(await Promise.race([codeOf(p), sleep(500).then(() => 'pending')]), 'CHROME_NOT_OPEN')
            assert.equal(a.last('cmd').ms, 10000)
        })

        it('PLG-09 replace 被外掛拒絕 → 原分頁維持受控、不關閉連線；結果之後隨即結束者不換授權', async () => {
            const { manager, genPeer } = genManager()
            const a = genPeer({ replace: { isOk: false, code: 'UNREACHABLE' } })
            const first = a.allow()
            await assert.rejects(manager.open({ mode: 'replace' }), { code: 'E_PLUGIN_UNREACHABLE' })
            assert.deepEqual([a.closed, manager.isOpen()], [null, true])
            const b = genPeer()
            const second = b.allow()
            assert.notEqual(second, first)
            const p = manager.open({ mode: 'replace' })
            await sleep(5)
            b.say({ type: 'result', id: b.last('cmd').id, isOk: true, value: { url: 'about:blank' } })
            b.say({ type: 'end', grant: second, reason: 'closed' })
            assert.equal(await codeOf(p), 'CHROME_NOT_OPEN')
            assert.equal(manager.isOpen(), false)
        })

        it('PLG-09 沒有受控分頁或中斷中 → 操作不執行，503', async () => {
            const { manager, genPeer } = genManager()
            const run = () => codeOf(manager.withPage(() => assert.fail('不應執行')))
            assert.equal(await run(), 'CHROME_NOT_OPEN')
            for (const mode of [undefined, 'replace']) {
                const { code, retry } = failInfo(await manager.open({ mode }).catch((e) => e))
                assert.deepEqual([code, retry], ['CHROME_NOT_OPEN', 'never'])
            }
            const a = genPeer()
            a.allow()
            a.leave()
            assert.equal(await run(), 'CHROME_NOT_OPEN')
        })

        it('PLG-09 開啟時之導頁：成功、失敗皆為已開啟，失敗之原因記於主控台；導頁期間控制已結束者為失敗', async () => {
            const { manager, genPeer, logs } = genManager()
            const replies = { url: { url: 'about:blank' }, navigate: { isOk: false, code: 'NET', text: 'net::ERR_CONNECTION_REFUSED' } }
            const a = genPeer(replies)
            const grant = a.allow()
            const r = await manager.open({ url: 'http://a.example/' })
            assert.deepEqual([r.state, r.gotoOk, r.gotoError], ['open', false, 'navigation failed: net::ERR_CONNECTION_REFUSED'])
            assert.equal(logs.length, 1)
            assert.match(JSON.stringify(logs[0]), /goto failed.*navigation failed: net::ERR_CONNECTION_REFUSED/)
            assert.match(inspect(logs[0], { depth: 5 }), /page\.goto: net::ERR_CONNECTION_REFUSED/, '給了 funLog 者附原錯誤')
            replies.navigate = { url: 'http://a.example/' }
            const ok = await manager.open({ url: 'http://a.example/' })
            assert.deepEqual(ok, { state: 'open', url: 'http://a.example/', reused: true, gotoOk: true, gotoError: null })
            delete replies.navigate
            replies.url = { url: 'about:blank' }
            const p = manager.open({ url: 'http://b.example/' })
            await sleep(5)
            a.say({ type: 'end', grant, reason: 'closed' })
            const { code, retry } = failInfo(await p.catch((e) => e))
            assert.deepEqual([code, retry], ['CHROME_NOT_OPEN', 'never'], '須由使用者允許，不是再 open 一次')
            assert.equal(logs.length, 1)
        })

        it('PLG-09 DELETE：沒有受控分頁者 closed:false；中斷期間者亦同，且其後之續行被拒', async () => {
            const { manager, genPeer, records } = genManager()
            assert.deepEqual(await manager.close(), { closed: false, reason: 'closed' })
            assert.deepEqual(records, [])
            const a = genPeer()
            const grant = a.allow()
            a.leave()
            assert.deepEqual(await manager.close(), { closed: false, reason: 'closed' })
            assert.deepEqual(records.at(-1), ['end', true, 'LOST'])
            const b = genPeer()
            b.say({ type: 'resume', grant, url: '' })
            assert.ok(b.last('refused') && !b.last('granted'))
        })

        it('PLG-09 DELETE 等外掛放開並解除後才回覆', async () => {
            const { manager, genPeer } = genManager()
            const a = genPeer()
            a.allow()
            let isDone = false
            const p = manager.close().then((r) => {
                isDone = true
                return r
            })
            await sleep(5)
            assert.deepEqual([a.last('cmd').op, isDone, manager.isOpen()], ['close', false, true])
            a.say({ type: 'result', id: a.last('cmd').id, isOk: true, value: {} })
            assert.deepEqual(await p, { closed: true })
            assert.equal(manager.isOpen(), false)
        })

        it('PLG-09 DELETE 沒有得到外掛之結果亦結束控制', async () => {
            const { manager, genPeer, records } = genManager()
            const a = genPeer({ close: { isOk: false, code: 'FAILED' } })
            a.allow()
            assert.deepEqual(await manager.close(), { closed: true })
            assert.equal(a.last('cmd').ms, 5000)
            assert.equal(manager.isOpen(), false)
            assert.equal(manager.snapshot().lastError, undefined)
            assert.deepEqual(records.at(-1), ['end', true, 'RELEASED'])
        })

        it('PLG-09 外掛所回之網址不是文字 → 固定失敗，不當成網址', async () => {
            const { manager, genPeer } = genManager()
            const a = genPeer({ url: {} })
            a.allow()
            const info = failInfo(await manager.open({}).catch((e) => e))
            assert.deepEqual([info.code, info.error], ['UNKNOWN', 'the operation failed'])
            assert.equal(manager.isOpen(), true, '控制維持')
        })

        it('PLG-09 沒有受控分頁而外掛已連上：plugin 仍列出該外掛；多個者列最後連上者', () => {
            const { manager, genPeer } = genManager()
            assert.deepEqual(manager.snapshot(), { state: 'closed', driver: 'plugin', plugin: { connected: false, browser: null, version: null, input: null, evaluate: null } })
            genPeer().info.version = '1.0'
            genPeer().info.version = '2.0'
            assert.deepEqual(manager.snapshot().plugin, { connected: true, browser: 'edge', version: '2.0', input: 'native', evaluate: true })
        })

    })

    describe('失敗之分類 PLG-07', () => {

        it('PLG-07 外掛之每一代碼 → 固定之狀態、代碼與文字；外掛所附之文字不送出', async () => {
            const want = {
                NO_GRANT: [503, 'CHROME_NOT_OPEN'],
                GONE: [503, 'CHROME_NOT_OPEN'],
                TIMEOUT: [504, 'TIMEOUT'],
                BAD_COMMAND: [500, 'UNKNOWN'],
                FAILED: [500, 'UNKNOWN'],
                BAD_URL: [500, 'UNKNOWN'],
                UNSAVED: [500, 'UNKNOWN'],
                DIALOG: [500, 'UNKNOWN'],
                TOO_LARGE: [500, 'UNKNOWN'],
                UNREACHABLE: [500, 'UNKNOWN'],
                EVALUATE_OFF: [403, 'EVALUATE_DISABLED'],
                NET: [500, 'UNKNOWN'],
            }
            const texts = new Map()
            for (const [code, [status, out]] of Object.entries(want)) {
                const { manager, genPeer } = genManager()
                const a = genPeer({ input: { isOk: false, code, text: 'private words' } })
                a.allow()
                const err = await manager.withPage(({ page }) => page.mouse.move(1, 1)).catch((e) => e)
                const info = failInfo(err)
                assert.deepEqual([info.status, info.code], [status, out], code)
                assert.equal(info.error.includes('private words'), false, code)
                if (!['TIMEOUT', 'NET'].includes(code)) assert.equal(isScriptError(err, info), false, `${code} 不是腳本自己之錯誤`)
                texts.set(code, info.error)
            }
            const own = ['BAD_URL', 'UNSAVED', 'DIALOG', 'TOO_LARGE', 'UNREACHABLE', 'EVALUATE_OFF', 'FAILED'].map((c) => texts.get(c))
            assert.equal(new Set(own).size, own.length, '各情形之說明不同')
        })

        it('PLG-07 外掛所附文字只採用兩種：腳本自己之錯誤，與格式為 net::ERR_ 之導頁失敗', async () => {
            const cases = [
                ['SCRIPT', 'boom', 'page.evaluate: boom'],
                ['SCRIPT', undefined, 'page.evaluate: '],
                ['NET', 'net::ERR_NAME_NOT_RESOLVED', 'page.goto: net::ERR_NAME_NOT_RESOLVED'],
                ['NET', 'net::ERR_X at https://example.com/?private', 'the browser extension could not do this'],
                ['NET', undefined, 'the browser extension could not do this'],
                ['FAILED', 'net::ERR_X', 'the browser extension could not do this'],
            ]
            for (const [code, text, message] of cases) {
                const { manager, genPeer } = genManager()
                genPeer({ evaluate: { isOk: false, code, ...(text === undefined ? {} : { text }) } }).allow()
                const err = await manager.withPage(({ page }) => page.evaluate('1')).catch((e) => e)
                assert.equal(err.message, message, `${code} ${text}`)
            }
        })

    })

    describe('保活 PLG-04', () => {

        // 真連線：本檔自備伺服器，不經 Hapi
        const start = async (limits) => {
            const records = []
            const link = createPluginLink({ token: CODE, record: (event, o) => records.push([event, o.ok, o.code]), limits: { ...LIMITS, ...limits } })
            link.attach({ inject: async () => ({ statusCode: 204 }) })
            const gone = new EventEmitter()
            link.on({ onMessage: () => {}, onClose: () => gone.emit('close') })
            await new Promise((resolve) => link.listener.listen(0, '127.0.0.1', resolve))
            return { link, records, gone, port: link.listener.address().port, stop: () => new Promise((resolve) => link.listener.close(resolve)) }
        }

        it('PLG-04 有回覆 ping 者維持連線；連續兩次沒有回覆即斷線', async () => {
            const s = await start({ msPing: 30 })
            try {
                const a = await pairPeer(await openPeer({ port: s.port }), { token: CODE })
                await sleep(200)
                assert.equal(s.link.peers().length, 1, '有回覆者仍在')
                assert.ok(a.seen('ping') >= 3)
                const n = a.seen('ping')
                a.isMute = true
                const closed = new Promise((resolve) => s.gone.once('close', resolve))
                await closed
                assert.equal(await a.closed, 1006, '直接斷線')
                assert.ok(a.seen('ping') - n <= 3)
                assert.equal(s.link.peers().length, 0)
                const b = await openPeer({ port: s.port })
                b.isMute = true
                await pairPeer(b, { token: CODE })
                await b.closed
                assert.equal(b.seen('ping'), LIMITS.missPing, '從未回覆者：恰送滿次數後斷線')
            }
            finally {
                s.link.stop()
                await s.stop()
            }
        })

        it('PLG-04 配對完成後之訊息逾上限 → 斷線；上限內者受理', async () => {
            const s = await start({ bytesMessage: 20000 })
            try {
                const a = await pairPeer(await openPeer({ port: s.port }), { token: CODE })
                a.send({ type: 'url', grant: 'ab'.repeat(16), url: 'x'.repeat(19000) })
                a.send({ type: 'setting', evaluate: true })
                await new Promise((resolve) => setTimeout(resolve, 50))
                assert.equal(s.link.peers()[0].info.evaluate, true, '上限內者受理')
                a.send({ type: 'url', grant: 'ab'.repeat(16), url: 'x'.repeat(21000) })
                assert.equal(await a.closed, 1009)
            }
            finally {
                s.link.stop()
                await s.stop()
            }
        })

        it('PLG-04 停止：全部連線以 4006 關閉，含未完成配對者', async () => {
            const s = await start({})
            const a = await pairPeer(await openPeer({ port: s.port }), { token: CODE })
            const b = await openPeer({ port: s.port })
            s.link.stop()
            assert.deepEqual(await Promise.all([a.closed, b.closed]), [CLOSE.STOPPING, CLOSE.STOPPING])
            await s.stop()
        })

        it('PLG-04 停止：對方不回應關閉者，稍後強制斷線，不使伺服器無法結束', async () => {
            const s = await start({})
            const a = await pairPeer(await openPeer({ port: s.port }), { token: CODE })
            a.ws.pause()
            s.link.stop()
            const r = await Promise.race([s.stop().then(() => 'stopped'), sleep(4000).then(() => 'waiting')])
            a.ws.terminate()
            assert.equal(r, 'stopped')
        })

    })

    describe('設定與紀錄 PLG-10', () => {

        it('PLG-10 driver 之優先序與無效值', () => {
            assert.equal(resolveDriver(undefined, undefined), 'playwright')
            assert.equal(resolveDriver('plugin', 'playwright'), 'plugin', '選項優先於環境變數')
            assert.equal(resolveDriver(undefined, 'plugin'), 'plugin')
            for (const v of [undefined, null, '']) assert.equal(resolveDriver(v, v), 'playwright', '視為未給')
            for (const v of ['Plugin', 'firefox', 5, true, {}, ['plugin'], 'toString']) assert.throws(() => resolveDriver(v, undefined), { code: 'SCREENCTL_CONFIG' }, String(v))
            assert.throws(() => resolveDriver(undefined, 'x'), { code: 'SCREENCTL_CONFIG' })
        })

        it('PLG-10 配對碼檔之預設位置：與權杖檔同夾、同命名規則而不同檔', () => {
            const home = () => '/home/u'
            for (const [port, host] of [[7000, '127.0.0.1'], [7001, '0.0.0.0'], [7000, '::1']]) {
                const [a, b] = [defaultTokenFile(port, host, home), defaultPluginTokenFile(port, host, home)]
                assert.notEqual(a, b)
                assert.equal(b.replace('plugin-token-', 'token-'), a)
            }
        })

        it('PLG-10 驅動為 playwright 者不回 plugin 設定', () => {
            const base = { port: 8829, token: 'caller-0123456789abcdef', auditLog: false }
            assert.equal('plugin' in resolveSecurity({ ...base, pluginToken: 'bad' }, { SCREENCTL_PLUGIN_TOKEN: 'bad' }, {}), false)
            assert.deepEqual(resolveSecurity({ ...base, pluginToken: CODE }, {}, { driver: 'plugin' }).plugin.token, CODE)
        })

        it('PLG-10 操作紀錄：只有種類、來源位址、成敗與代碼；不在表上之種類與不合格式之代碼不記', () => {
            const { ts, ...r } = buildPluginEntry('end', { ip: '::ffff:127.0.0.1', ok: true, code: 'CLOSED', url: 'https://example.com/?a=1' })
            assert.ok(Date.parse(ts))
            assert.deepEqual(r, { event: 'plugin.end', ip: '127.0.0.1', ok: true, code: 'CLOSED' })
            for (const code of [undefined, '', 'closed', 'https://a.example', 'A'.repeat(41), null]) {
                assert.equal('code' in buildPluginEntry('pair', { ip: '127.0.0.1', ok: false, code }), false, String(code))
            }
            for (const event of ['other', '', 'toString']) assert.equal(buildPluginEntry(event, { ip: '127.0.0.1', ok: true }), null)
        })

    })

})
