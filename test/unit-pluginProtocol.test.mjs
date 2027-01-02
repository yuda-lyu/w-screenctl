// 外掛驅動之協定表與配對碼驗算（規則帳本 PLG-02、PLG-03、PLG-04）：兩端依同一份表檢查收到之訊息
import assert from 'node:assert/strict'
import { PROTOCOL, LIMITS, CLOSE, FAILS, END_BY_PLUGIN, END_BY_SERVER, OPS, MESSAGE_TYPES, readMessage, isArgs, isToken, toServerOrigin } from '../src/plugin/core/protocol.js'
import { genNonce, genProof, checkProof } from '../src/plugin/core/pairing.js'
import { resolveSecurity } from '../src/security.mjs'
import { isUrlOk } from '../src/plugin/core/commands.js'

const HEX64 = 'ab'.repeat(32)
const GRANT = 'cd'.repeat(16)
const INFO = { browser: 'chrome', version: '140.0.1.2', platform: 'win', input: 'native', evaluate: false }
const MOUSE = { kind: 'mouse', type: 'move', x: 1, y: 2.5, button: 'none', buttons: 0, clickCount: 0, modifiers: 0 }
const KEY = { kind: 'key', type: 'down', key: 'a', code: 'KeyA', keyCode: 65, location: 0, text: 'a', modifiers: 0, isRepeat: false, commands: [] }

// 種類 → [方向, 一則合格之訊息]
const GOOD = {
    hello: ['plugin', { protocol: 1, nonce: HEX64 }],
    welcome: ['server', { protocol: 1, nonce: HEX64, mac: HEX64 }],
    prove: ['plugin', { mac: HEX64, info: INFO }],
    ready: ['server', {}],
    ping: ['server', {}],
    pong: ['plugin', {}],
    grant: ['plugin', { url: 'https://example.com/' }],
    resume: ['plugin', { grant: GRANT, url: '' }],
    granted: ['server', { grant: GRANT }],
    refused: ['server', {}],
    url: ['plugin', { grant: GRANT, url: 'about:blank' }],
    setting: ['plugin', { evaluate: true }],
    cmd: ['server', { id: 1, grant: GRANT, op: 'url', args: {}, ms: 5000 }],
    result: ['plugin', { id: 1, isOk: true, value: { any: [1] } }],
}
const read = (type, fields, from) => readMessage(JSON.stringify({ type, ...fields }), from)

describe('unit-pluginProtocol：協定表與配對碼', () => {

    describe('訊息 PLG-02', () => {

        it('PLG-02 表上每一種訊息：合格者原樣取得，方向相反者不受理', () => {
            const list = (a) => a.map(([type, from]) => `${type}:${from}`).sort()
            assert.deepEqual(list(MESSAGE_TYPES.filter((m) => m.type !== 'end').map((m) => [m.type, m.from])), list(Object.entries(GOOD).map(([type, [from]]) => [type, from])), '每一種皆須有一則範例')
            for (const [type, [from, fields]] of Object.entries(GOOD)) {
                assert.deepEqual(read(type, fields, from), { type, ...fields }, type)
                assert.equal(read(type, fields, from === 'plugin' ? 'server' : 'plugin'), null, `${type} 由另一端送出`)
            }
        })

        it('PLG-02 多一欄、少一欄、欄位之型別不符者皆不受理', () => {
            for (const [type, [from, fields]] of Object.entries(GOOD)) {
                assert.equal(read(type, { ...fields, extra: 1 }, from), null, `${type} 多一欄`)
                for (const k of Object.keys(fields)) {
                    const { [k]: _, ...rest } = fields
                    if (!(type === 'result' && k === 'value')) assert.equal(read(type, rest, from), null, `${type} 少 ${k}`)
                    if (k === 'value') continue // 結果之內容不限，由使用處檢查
                    for (const bad of [null, [], { a: 1 }, 1.5, -1, '\u0000', `${HEX64}0`]) {
                        if (k === 'args' && !Array.isArray(bad) && typeof bad === 'object' && bad !== null) continue
                        if (k === 'url' && typeof bad === 'string') continue
                        assert.equal(read(type, { ...fields, [k]: bad }, from), null, `${type}.${k} = ${JSON.stringify(bad)}`)
                    }
                }
            }
        })

        it('PLG-02 end 之原因依方向而異；不在表上者不受理', () => {
            for (const reason of END_BY_PLUGIN) {
                assert.ok(read('end', { grant: GRANT, reason }, 'plugin'), reason)
                assert.equal(read('end', { grant: GRANT, reason }, 'server'), null, `${reason} 由伺服器送出`)
            }
            for (const reason of END_BY_SERVER) {
                assert.ok(read('end', { grant: GRANT, reason }, 'server'), reason)
                assert.equal(read('end', { grant: GRANT, reason }, 'plugin'), null, `${reason} 由外掛送出`)
            }
            assert.equal(read('end', { grant: GRANT, reason: 'lost' }, 'plugin'), null)
        })

        it('PLG-02 不是 JSON 物件、沒有種類、種類為物件內建之名稱者不受理', () => {
            for (const data of ['', 'x', '1', 'null', '[]', '{}', '{"type":1}', '{"type":"toString"}', '{"type":"__proto__"}', '{"type":"constructor"}', Buffer.from('{"type":"pong"}'), undefined, null, 5]) {
                assert.equal(readMessage(data, 'plugin'), null, String(data))
            }
            assert.deepEqual(readMessage('{"type":"pong"}', 'plugin'), { type: 'pong' }, '對照：合格者受理')
        })

        it('PLG-02 指令之編號與時限：界線內受理、界線外不受理', () => {
            const isCmd = (o) => read('cmd', { ...GOOD.cmd[1], ...o }, 'server') !== null
            const isResult = (o) => read('result', { ...GOOD.result[1], ...o }, 'plugin') !== null
            const max = Number.MAX_SAFE_INTEGER
            assert.deepEqual([0, 1, max, max + 1].map((id) => isCmd({ id })), [false, true, true, false])
            assert.deepEqual([0, 1, max, max + 1].map((id) => isResult({ id })), [false, true, true, false])
            assert.deepEqual([0, 1, 320000, 320001].map((ms) => isCmd({ ms })), [false, true, true, false])
        })

        it('PLG-02 結果：代碼須在表上；文字至多 20,000 字元', () => {
            for (const code of FAILS) assert.ok(read('result', { id: 1, isOk: false, code }, 'plugin'), code)
            assert.equal(read('result', { id: 1, isOk: false, code: 'OTHER' }, 'plugin'), null)
            assert.ok(read('result', { id: 1, isOk: false, code: 'SCRIPT', text: 'x'.repeat(20000) }, 'plugin'))
            assert.equal(read('result', { id: 1, isOk: false, code: 'SCRIPT', text: 'x'.repeat(20001) }, 'plugin'), null)
        })

    })

    describe('指令之參數 PLG-02', () => {

        it('PLG-02 各指令之參數：界線內受理、界線外不受理', () => {
            assert.deepEqual(Object.keys(OPS).sort(), ['close', 'evaluate', 'input', 'navigate', 'replace', 'screenshot', 'url'])
            const ok = [
                ['url', {}], ['screenshot', {}], ['close', {}],
                ['navigate', { url: 'x' }], ['navigate', { url: 'x'.repeat(65536) }],
                ['evaluate', { script: 'x'.repeat(100000) }],
                ['replace', { next: GRANT }],
                ['input', { events: [MOUSE] }], ['input', { events: Array(100).fill(KEY) }],
            ]
            const bad = [
                ['url', { a: 1 }], ['screenshot', null], ['close', []], ['other', {}], ['toString', {}],
                ['navigate', {}], ['navigate', { url: '' }], ['navigate', { url: 'x'.repeat(65537) }], ['navigate', { url: 5 }],
                ['evaluate', { script: '' }], ['evaluate', { script: 'x'.repeat(100001) }],
                ['replace', { next: GRANT.slice(1) }], ['replace', { next: GRANT.toUpperCase() }],
                ['input', { events: [] }], ['input', { events: Array(101).fill(KEY) }], ['input', { events: KEY }], ['input', { events: [null] }],
            ]
            for (const [op, args] of ok) assert.equal(isArgs(op, args), true, `${op} ${JSON.stringify(args).slice(0, 60)}`)
            for (const [op, args] of bad) assert.equal(isArgs(op, args), false, `${op} ${String(JSON.stringify(args)).slice(0, 60)}`)
        })

        it('PLG-02 輸入事件之每一欄：界線內受理、界線外不受理', () => {
            const isOk = (e) => isArgs('input', { events: [e] })
            const WHEEL = { kind: 'wheel', x: 0, y: 0, dx: 0, dy: -10000, modifiers: 15 }
            const ok = [
                MOUSE, KEY, WHEEL, { kind: 'text', text: '😀' }, { kind: 'text', text: '中' },
                { ...MOUSE, x: 50000, y: -50000, buttons: 7, clickCount: 2, modifiers: 15 },
                { ...KEY, keyCode: 255, location: 3, text: '', commands: ['a', 'b'] }, { ...KEY, keyCode: 0 },
            ]
            const bad = [
                {}, { kind: 'toString' }, { ...MOUSE, kind: 'key' }, { kind: 'text', text: '' }, { kind: 'text', text: 'abc' },
                { ...MOUSE, x: 50001 }, { ...MOUSE, y: '1' }, { ...MOUSE, type: 'click' }, { ...MOUSE, button: 'back' }, { ...MOUSE, buttons: 8 }, { ...MOUSE, clickCount: 3 }, { ...MOUSE, modifiers: 16 }, { ...MOUSE, extra: 1 },
                { ...WHEEL, dy: 10001 }, { ...WHEEL, dx: null },
                { ...KEY, type: 'press' }, { ...KEY, key: '' }, { ...KEY, code: 'x'.repeat(31) }, { ...KEY, keyCode: 256 }, { ...KEY, location: 4 }, { ...KEY, text: 'ab' }, { ...KEY, isRepeat: 1 },
                { ...KEY, commands: ['a', 'b', 'c'] }, { ...KEY, commands: ['a b'] }, { ...KEY, commands: 'a' },
            ]
            for (const e of ok) assert.equal(isOk(e), true, JSON.stringify(e))
            for (const e of bad) assert.equal(isOk(e), false, JSON.stringify(e))
        })

        it('PLG-02 可開啟之網址：http、https、about:blank；file 只在瀏覽器允許時', () => {
            for (const url of ['http://a.example', 'https://a.example/b?c#d', 'about:blank', 'HTTP://A.EXAMPLE']) assert.equal(isUrlOk(url, false), true, url)
            for (const url of ['', 'x', 'about:version', 'about:blank#x', 'chrome://settings', 'chrome-extension://a/b', 'edge://settings', 'javascript:1', 'data:text/html,x', 'ftp://a.example', 'view-source:http://a.example', 'devtools://a', 'blob:http://a.example/x']) {
                assert.equal(isUrlOk(url, true), false, url)
            }
            assert.equal(isUrlOk('file:///etc/hostname', true), true)
            assert.equal(isUrlOk('file:///etc/hostname', false), false)
        })

    })

    describe('配對碼 PLG-03、PLG-04', () => {

        it('PLG-03 證明只對同一配對碼、同一端、同兩個亂數成立', async () => {
            const [a, b] = [genNonce(), genNonce()]
            assert.match(a, /^[0-9a-f]{64}$/)
            assert.notEqual(a, b)
            const code = 'pairing-code-0123456789'
            const proof = await genProof(code, 'server', a, b)
            assert.match(proof, /^[0-9a-f]{64}$/)
            assert.equal(await checkProof(code, 'server', a, b, proof), true)
            for (const [name, args] of Object.entries({
                '另一配對碼': ['pairing-code-012345678X', 'server', a, b, proof],
                '另一端': [code, 'plugin', a, b, proof],
                '亂數對調': [code, 'server', b, a, proof],
                '外掛亂數不同': [code, 'server', b, b, proof],
                '伺服器亂數不同': [code, 'server', a, a, proof],
                '證明改一位': [code, 'server', a, b, `${proof[0] === '0' ? '1' : '0'}${proof.slice(1)}`],
                '證明不足': [code, 'server', a, b, proof.slice(0, 62)],
                '空證明': [code, 'server', a, b, ''],
            })) assert.equal(await checkProof(...args), false, name)
        })

        it('PLG-03 證明為 HMAC-SHA256，內容為「字樣:外掛亂數:伺服器亂數」', async () => {
            const { createHmac } = await import('node:crypto')
            const want = createHmac('sha256', 'pairing-code-0123456789').update(`plugin:${HEX64}:${'0'.repeat(64)}`).digest('hex')
            assert.equal(await genProof('pairing-code-0123456789', 'plugin', HEX64, '0'.repeat(64)), want)
        })

        it('PLG-04 配對碼之格式：外掛與伺服器之判定相同', () => {
            const isOkOnServer = (v) => {
                try {
                    resolveSecurity({ port: 8829, token: 'caller-0123456789abcdef', driver: 'plugin', pluginToken: v, auditLog: false }, {}, { driver: 'plugin' })
                    return true
                }
                catch (err) {
                    assert.equal(err.code, 'SCREENCTL_CONFIG')
                    return false
                }
            }
            const cases = { ['x'.repeat(16)]: true, ['!~'.repeat(128)]: true, ['x'.repeat(15)]: false, ['x'.repeat(257)]: false, [`${'x'.repeat(16)} y`]: false, [`${'x'.repeat(16)}中`]: false }
            for (const [v, want] of Object.entries(cases)) {
                assert.equal(isToken(v), want, JSON.stringify(v.slice(0, 20)))
                assert.equal(isOkOnServer(v), want, `伺服器：${JSON.stringify(v.slice(0, 20))}`)
            }
            for (const v of [undefined, null, 5, {}, ['x'.repeat(16)], `${'x'.repeat(16)}\n`]) assert.equal(isToken(v), false) // 頭尾空白於彈出頁與伺服器讀取時即去除
        })

        it('PLG-02 伺服器位址：只接受 http、https 之位址，正規化為來源', () => {
            const cases = {
                'http://127.0.0.1:7000': 'http://127.0.0.1:7000',
                '  http://127.0.0.1:7000/  ': 'http://127.0.0.1:7000',
                'HTTPS://Box.Example:443': 'https://box.example',
                'http://[::1]:7000': 'http://[::1]:7000',
                'http://a:b@127.0.0.1:7000': '',
                'http://127.0.0.1:7000/plugin': '',
                'http://127.0.0.1:7000/?a=1': '',
                'http://127.0.0.1:7000/#a': '',
                'ws://127.0.0.1:7000': '',
                'file:///a': '',
                '127.0.0.1:7000': '',
                '': '',
                'x': '',
            }
            for (const [v, want] of Object.entries(cases)) assert.equal(toServerOrigin(v), want, JSON.stringify(v))
            for (const v of [undefined, null, 5, {}]) assert.equal(toServerOrigin(v), '')
        })

        it('PLG-04 上限與時限、關閉代碼：與規格所載之數值相同，且不可改寫', () => {
            const { msPair, msPing, missPing, msRetry, msLost, maxUnpaired, bytesUnpaired, bytesMessage, bytesResult } = LIMITS
            assert.deepEqual({ msPair, msPing, missPing, msRetry, msLost, maxUnpaired, bytesUnpaired, bytesMessage, bytesResult }, {
                msPair: 5000, msPing: 10000, missPing: 2, msRetry: 5000, msLost: 60000, maxUnpaired: 5, bytesUnpaired: 8192, bytesMessage: 67108864, bytesResult: 50331648,
            })
            assert.ok(LIMITS.msSilent > msPing * (missPing + 1), '外掛判定中斷晚於伺服器')
            assert.equal(Number.isInteger(PROTOCOL), true)
            const codes = Object.values(CLOSE)
            assert.equal(new Set(codes).size, codes.length, '代碼不重複')
            for (const c of codes) assert.ok(c >= 4000 && c <= 4999)
            for (const v of [LIMITS, CLOSE, FAILS, END_BY_PLUGIN, END_BY_SERVER]) assert.equal(Object.isFrozen(v), true)
        })

    })

})
