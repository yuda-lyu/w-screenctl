// 外掛驅動之頁面操作（規則帳本 PLG-07、PLG-08）：鍵盤表與 playwright-core 逐鍵比對、事件之展開、evaluate 之值往返
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'
import { createRequire } from 'node:module'
import { LAYOUT_KEYS, hasKey, describeKey } from '../src/util/keyLayout.mjs'
import macCommands from '../src/util/macCommands.mjs'
import opLimits from '../src/util/opLimits.mjs'
import genPluginPage, { genInputState } from '../src/util/pluginPage.mjs'
import parseEvalValue from '../src/util/parseEvalValue.mjs'
import pageEval from '../src/plugin/core/pageEval.js'
import { isArgs } from '../src/plugin/core/protocol.js'

// ── playwright-core 之表：自已安裝版本之檔案取出，升級後不同即轉紅 ──────────

const fileBundle = path.join(path.dirname(createRequire(import.meta.url).resolve('playwright-core/package.json')), 'lib/coreBundle.js')
const bundle = fs.readFileSync(fileBundle, 'utf8')
const between = (from, to, start = 0) => {
    const a = bundle.indexOf(from, start)
    const b = bundle.indexOf(to, a + from.length)
    assert.ok(a >= 0 && b > a, `playwright-core 之內容已不同：找不到 ${from}`)
    return { text: bundle.slice(a + from.length, b), at: a }
}

const evalText = (text, ctx = {}) => vm.runInNewContext(text, ctx)

function readPlaywrightLayout() {
    const table = between('USKeyboardLayout = {', '\n    };').text
    const layout = evalText(`({${table}\n})`, { keypadLocation: 3 })
    const build = between('function buildLayoutClosure(layout)', '\nvar keypadLocation2')
    const aliases = evalText(`new Map(${between('aliases = /* @__PURE__ */ new Map(', ']);', build.at).text}])`)
    return evalText(`(function buildLayoutClosure(layout)${build.text})`, { aliases, assert: () => {} })(layout)
}

const genPage = ({ platform = 'win', input = genInputState() } = {}) => {
    const sent = []
    const page = genPluginPage({
        grant: { url: 'about:blank', input },
        platform,
        send: async (op, args, ms) => {
            sent.push({ op, args, ms })
            return op === 'evaluate' ? { value: undefined } : {}
        },
    })
    return { page, sent, input, events: () => sent.flatMap((m) => m.args.events || []) }
}
const brief = (e) => (e.kind === 'key' ? `${e.type}:${e.code}:${e.modifiers}${e.isRepeat ? ':r' : ''}${e.text ? `:${e.text}` : ''}` : e.kind === 'text' ? `text:${e.text}` : `${e.type || 'wheel'}:${e.button}:${e.buttons}:${e.clickCount}:${e.modifiers}`)

describe('unit-pluginPage：頁面操作之展開', () => {

    describe('鍵盤表 PLG-07', () => {

        it('PLG-07 每一鍵名於各種修飾鍵下之欄位與 playwright-core 相同', () => {
            const layout = readPlaywrightLayout()
            assert.deepEqual([...LAYOUT_KEYS].sort(), [...layout.keys()].sort())
            assert.ok(LAYOUT_KEYS.length > 200)
            for (const name of layout.keys()) {
                for (const mods of [[], ['Shift'], ['Control'], ['Alt'], ['Meta'], ['Shift', 'Control']]) {
                    const held = new Set(mods)
                    const base = layout.get(name)
                    const d = held.has('Shift') && base.shifted ? base.shifted : base
                    const isPlain = held.size === 0 || (held.size === 1 && held.has('Shift'))
                    assert.deepEqual(describeKey(name, held, false), {
                        key: d.key, code: d.code, keyCode: d.keyCodeWithoutLocation, location: d.location, text: isPlain ? d.text : '',
                    }, `${name} + ${mods}`)
                }
            }
        })

        it('PLG-07 不在表上之鍵名以 Playwright 之文字拋錯', () => {
            for (const name of ['a', 'A', 'Enter', 'KeyA', ' ']) assert.equal(hasKey(name), true, name)
            for (const name of ['Nope', '', '中', 'ab', 'toString', '__proto__']) {
                assert.equal(hasKey(name), false, name)
                assert.throws(() => describeKey(name, new Set(), false), { message: `Unknown key: "${name}"` })
            }
        })

        it('PLG-07 ControlOrMeta：依瀏覽器所在之電腦', () => {
            assert.equal(describeKey('ControlOrMeta', new Set(), false).code, 'ControlLeft')
            assert.equal(describeKey('ControlOrMeta', new Set(), true).code, 'MetaLeft')
        })

        it('PLG-07 macOS 之編輯指令：與 playwright-core 之表相同（不含 insert 開頭者），且合於協定', () => {
            const at = bundle.indexOf('init_macEditingCommands = __esm')
            const table = evalText(`({${between('macEditingCommands = {', '};', at).text}})`)
            const names = Object.keys(table)
            assert.ok(names.length > 80)
            let n = 0
            for (const name of names) {
                const mods = name.split('+')
                const code = mods.pop()
                const want = [table[name]].flat().filter((v) => !v.startsWith('insert')).map((v) => v.replace(/:$/, ''))
                const got = macCommands(code, new Set(mods))
                assert.deepEqual(got, want, name)
                assert.equal(isArgs('input', { events: [{ kind: 'key', type: 'down', key: 'a', code, keyCode: 1, location: 0, text: '', modifiers: 0, isRepeat: false, commands: got }] }), true, name)
                n += want.length
            }
            assert.ok(n > 60)
            assert.deepEqual(macCommands('KeyA', new Set(['Control', 'Meta'])), [])
            assert.deepEqual(macCommands('toString', new Set()), [])
        })

    })

    describe('鍵盤事件 PLG-07', () => {

        it('PLG-07 組合鍵：修飾鍵依序按下、反序放開，遮罩逐事件變動', async () => {
            const { page, events } = genPage()
            await page.keyboard.press('Control+Shift+ArrowLeft')
            assert.deepEqual(events().map(brief), ['down:ControlLeft:2', 'down:ShiftLeft:10', 'down:ArrowLeft:10', 'up:ArrowLeft:10', 'up:ShiftLeft:2', 'up:ControlLeft:0'])
            for (const e of events()) assert.equal(isArgs('input', { events: [e] }), true, '須合於協定')
        })

        it('PLG-07 四個修飾鍵之遮罩：Alt 1、Control 2、Meta 4、Shift 8', async () => {
            for (const [name, mask] of [['Alt', 1], ['Control', 2], ['Meta', 4], ['Shift', 8]]) {
                const { page, events } = genPage()
                await page.keyboard.press(`${name}+a`)
                assert.deepEqual(events().map((e) => e.modifiers), [mask, mask, mask, 0], name)
            }
        })

        it('PLG-07 同一鍵按下兩次：第二次為重複', async () => {
            const { page, events } = genPage()
            await page.keyboard.press('Shift+Shift')
            assert.deepEqual(events().map(brief), ['down:ShiftLeft:8', 'down:ShiftLeft:8:r', 'up:ShiftLeft:0', 'up:ShiftLeft:0'])
        })

        it('PLG-07 有不認得之鍵名者一個事件都不送，不影響其後之按鍵', async () => {
            const { page, sent, events } = genPage()
            for (const keys of ['Nope', 'Control+Nope', 'a+', 'Nope+a']) {
                await assert.rejects(async () => page.keyboard.press(keys), /^Error: Unknown key: /, keys)
            }
            assert.deepEqual(sent, [])
            await page.keyboard.press('a')
            assert.deepEqual(events().map(brief), ['down:KeyA:0:a', 'up:KeyA:0'], '對照：認得者送出，不帶修飾鍵、不為重複')
        })

        it('PLG-07 macOS：按下時附編輯指令，放開時不附；其他平台一律不附', async () => {
            const mac = genPage({ platform: 'mac' })
            await mac.page.keyboard.press('ControlOrMeta+a')
            assert.deepEqual(mac.events().map((e) => [e.type, e.code, e.commands]), [['down', 'MetaLeft', []], ['down', 'KeyA', ['selectAll']], ['up', 'KeyA', []], ['up', 'MetaLeft', []]])
            const win = genPage({ platform: 'win' })
            await win.page.keyboard.press('ControlOrMeta+a')
            assert.deepEqual(win.events().map((e) => [e.code, e.commands]), [['ControlLeft', []], ['KeyA', []], ['KeyA', []], ['ControlLeft', []]])
        })

        it('PLG-07 打字：在表上者按鍵、其餘直接送入；每段至多 100 個事件，一個字不拆開，次序不變', async () => {
            const { page, sent, events } = genPage()
            const text = 'aB中'.repeat(50)
            await page.keyboard.type(text)
            assert.ok(sent.length > 1)
            for (const m of sent) {
                assert.ok(m.args.events.length <= 100)
                assert.equal(m.args.events.filter((e) => e.type === 'down').length, m.args.events.filter((e) => e.type === 'up').length, '一個字之按下與放開在同一段')
                assert.equal(isArgs('input', m.args), true)
            }
            assert.equal(events().filter((e) => e.kind === 'text' || e.type === 'down').map((e) => e.text).join(''), text)
            const empty = genPage()
            await empty.page.keyboard.type('')
            assert.deepEqual(empty.sent, [], '沒有內容者不送')
        })

        it('PLG-07 打字分段共用一個時限：後段之時限少於前段', async () => {
            const input = genInputState()
            const ms = []
            const page = genPluginPage({
                grant: { url: '', input },
                platform: 'win',
                send: async (op, args, v) => {
                    ms.push(v)
                    await new Promise((resolve) => setTimeout(resolve, 30))
                    return {}
                },
            })
            await page.keyboard.type('a'.repeat(150))
            assert.equal(ms.length, 3)
            assert.ok(ms[1] <= ms[0] - 20 && ms[2] <= ms[1] - 20, JSON.stringify(ms))
            assert.ok(ms.every((v) => Number.isInteger(v) && v >= 1))
        })

    })

    describe('滑鼠事件 PLG-07', () => {

        it('PLG-07 點擊、雙擊、按住移動、放開、滾輪之欄位', async () => {
            const { page, events, sent } = genPage()
            await page.mouse.click(10, 20, { button: 'right' })
            await page.mouse.dblclick(11, 21)
            await page.mouse.move(1, 2)
            await page.mouse.down()
            await page.mouse.move(3, 4)
            await page.mouse.up()
            await page.mouse.wheel(5, -6)
            assert.deepEqual(events().map(brief), [
                'move:none:0:0:0', 'down:right:2:1:0', 'up:right:0:1:0',
                'move:none:0:0:0', 'down:left:1:1:0', 'up:left:0:1:0', 'down:left:1:2:0', 'up:left:0:2:0',
                'move:none:0:0:0', 'down:left:1:1:0', 'move:left:1:0:0', 'up:left:0:1:0',
                'wheel:undefined:undefined:undefined:0',
            ])
            assert.deepEqual(events().at(-1), { kind: 'wheel', x: 3, y: 4, dx: 5, dy: -6, modifiers: 0 })
            for (const m of sent) assert.equal(isArgs('input', m.args), true)
        })

        it('PLG-07 時限為操作所剩者；用完後至少 1 毫秒，補做之放開則另有自己之時限', async () => {
            const { page, sent, events } = genPage()
            await page.mouse.click(1, 2)
            const total = opLimits.of['chrome/mouse/click']()
            assert.ok(sent[0].ms <= total && sent[0].ms > total - 1000, String(sent[0].ms))
            assert.deepEqual(events().map(brief), ['move:none:0:0:0', 'down:left:1:1:0', 'up:left:0:1:0'], '未指定按鍵者為左鍵')
            const t = performance.now()
            performance.now = () => t + 1e6
            try {
                sent.length = 0
                await page.mouse.move(3, 4)
                await page.mouse.up({ button: 'middle' })
                await page.keyboard.up('Shift')
            }
            finally {
                delete performance.now
            }
            assert.deepEqual(sent.map((m) => m.ms), [1, opLimits.release, opLimits.release])
            assert.deepEqual(events().map(brief), ['move:none:0:0:0', 'up:middle:0:1:0', 'up:ShiftLeft:0'])
        })

    })

    describe('其他指令 PLG-07', () => {

        it('PLG-07 網址、導頁、截圖、執行程式碼：送出之指令、參數與時限，回覆之轉換；缺所需欄位者為失敗', async () => {
            const sent = []
            let replies = {}
            const grant = { url: 'about:blank', input: genInputState() }
            const page = genPluginPage({
                grant,
                platform: 'win',
                send: async (...a) => {
                    sent.push(a)
                    return replies[a[0]]
                },
            })
            replies = { url: { url: 'http://a.example/1' }, navigate: { url: 'http://a.example/2' }, screenshot: { data: Buffer.from('png').toString('base64') }, evaluate: { value: ['a', 1, 2] } }
            await page.loadUrl()
            assert.equal(page.url(), 'http://a.example/1')
            await page.goto('http://b.example/')
            assert.equal(page.url(), 'http://a.example/2')
            const png = await page.screenshot()
            assert.ok(Buffer.isBuffer(png) && png.toString() === 'png')
            assert.deepEqual(await page.evaluate('[1, 2]'), [1, 2])
            await page.goto('http://b.example/', { timeout: 7 })
            await page.screenshot({ timeout: 8 })
            assert.deepEqual(sent, [
                ['url', {}, 5000], ['navigate', { url: 'http://b.example/' }, 15000], ['screenshot', {}, 5000], ['evaluate', { script: '[1, 2]' }, 6000],
                ['navigate', { url: 'http://b.example/' }, 7], ['screenshot', {}, 8],
            ])
            for (const bad of [undefined, null, {}, { url: 1, data: 1 }]) {
                replies = { url: bad, navigate: bad, screenshot: bad, evaluate: undefined }
                await assert.rejects(page.loadUrl(), { code: 'E_PLUGIN_FAILED', message: 'the extension returned no url' })
                await assert.rejects(page.goto('x'), { code: 'E_PLUGIN_FAILED', message: 'the extension returned no url' })
                await assert.rejects(page.screenshot(), { code: 'E_PLUGIN_FAILED', message: 'the extension returned no data' })
                assert.equal(page.url(), 'http://a.example/2', '失敗者網址不變')
            }
            assert.equal(await page.evaluate('x'), undefined)
        })

    })

    describe('執行程式碼之值 PLG-08', () => {

        // 於另一個全域執行，型別之判斷不得依賴本檔之全域
        const run = async (script) => {
            const ctx = vm.createContext({ btoa, URL, script })
            const wire = await vm.runInContext(`(${pageEval})(script)`, ctx)
            return parseEvalValue(wire === undefined ? undefined : JSON.parse(JSON.stringify(wire)))
        }

        it('PLG-08 各型別往返後之值', async () => {
            const cases = {
                undefined,
                'null': null,
                'true': true,
                '"中😀"': '中😀',
                '""': '',
                '1.5': 1.5,
                NaN,
                Infinity,
                '-Infinity': -Infinity,
                '-0': -0,
                '12345678901234567890n': 12345678901234567890n,
                'Symbol("x")': undefined,
                '() => 1': undefined,
                'function f() { return 1 }': undefined,
                'async function f() {}': undefined,
                'new Date(5)': new Date(5),
                '/a+/gi': /a+/gi,
                '[1, , null]': [1, undefined, null],
                '({ a: { b: [undefined] } })': { a: { b: [undefined] } },
                'new Map([[1, 2]])': {},
                'new Set([1])': {},
                'Promise.resolve([1n])': [1n],
                '({ then(f) { f(7) } })': 7,
                '({ toJSON() { return 9 } })': { toJSON: {} },
                'Object.create({ toJSON() { return { a: 1 } } })': { a: 1 },
                'Object.create({ toJSON() { throw 1 } })': {},
                '({ toJSON: 5, f() {} })': { toJSON: 5, f: undefined },
                'Object.assign(Object.create(null), { a: 1 })': { a: 1 },
                'const j = Object.create({ toJSON() { return "x" } }); [j, j]': ['x', 'x'],
                '({ get x() { throw 1 }, y: 2 })': { y: 2 },
                'new Uint8Array([1, 2])': new Uint8Array([1, 2]),
                'new BigInt64Array([5n])': new BigInt64Array([5n]),
                'JSON.parse(\'{"__proto__":1,"a":2}\')': { a: 2 },
                '(async () => { await null; return "x" })()': 'x',
            }
            for (const [script, want] of Object.entries(cases)) assert.deepEqual(await run(script), want, script)
            for (const T of [Int8Array, Uint8Array, Uint8ClampedArray, Int16Array, Uint16Array, Int32Array, Uint32Array, Float32Array, Float64Array]) {
                assert.deepEqual(await run(`new ${T.name}([1, 200, 3])`), new T([1, 200, 3]), T.name)
            }
            for (const T of [BigInt64Array, BigUint64Array]) assert.deepEqual(await run(`new ${T.name}([5n, 2n ** 40n])`), new T([5n, 2n ** 40n]), T.name)
            const u8 = await run('new Uint8Array([1, 2, 3]).subarray(1)')
            assert.deepEqual([...u8], [2, 3], '只取檢視範圍')
            assert.equal((await run('new URL("http://a.example/b")')).href, 'http://a.example/b')
            assert.deepEqual([...new Uint8Array(await run('new Uint8Array([7, 8]).buffer'))], [7, 8])
        })

        it('PLG-08 來自另一個全域（如內嵌框架）之值，型別照認', async () => {
            const ctx = vm.createContext({ btoa, URL, script: 'outer', outer: [new Uint8Array([1, 2]), new Date(5), /a/g, new URL('http://a.example/b'), new Uint8Array([7]).buffer, new Error('m')] })
            const wire = vm.runInContext(`(${pageEval})(script)`, ctx)
            const [u8, date, re, url, buffer, err] = parseEvalValue(JSON.parse(JSON.stringify(wire)))
            assert.deepEqual([u8, date, re, url.href, [...new Uint8Array(buffer)]], [new Uint8Array([1, 2]), new Date(5), /a/g, 'http://a.example/b', [7]])
            assert.ok(err instanceof Error)
            assert.deepEqual([err.name, err.message], ['Error', 'm'])
        })

        it('PLG-08 循環參照與共用參照：還原為同一物件', async () => {
            const o = await run('const o = { a: [] }; o.self = o; o.a.push(o); o')
            assert.ok(o.self === o && o.a[0] === o)
            const [x, y] = await run('const c = { z: 1 }; [c, c]')
            assert.ok(x === y && x.z === 1)
        })

        it('PLG-08 Error：名稱、訊息、堆疊還原；拋出與拒絕者原樣拋出', async () => {
            const err = await run('const e = new TypeError("m"); e.stack = "s"; e')
            assert.ok(err instanceof Error)
            assert.deepEqual([err.name, err.message, err.stack], ['TypeError', 'm', 'TypeError: m\ns'])
            await assert.rejects(run('throw 5'), (v) => v === 5)
            await assert.rejects(run('Promise.reject("no")'), (v) => v === 'no')
        })

        it('PLG-08 以全域之間接 eval 執行：宣告於全域可見，且看不到轉換函數自己之變數', async () => {
            const ctx = vm.createContext({ btoa })
            const call = (script) => {
                ctx.script = script
                return vm.runInContext(`(${pageEval})(script)`, ctx)
            }
            call('var w1 = 5')
            assert.equal(call('w1'), 5)
            assert.equal(call('typeof seen + typeof TYPED'), 'undefinedundefined')
        })

        it('PLG-08 不認得之格式還原為 undefined，不拋錯', () => {
            for (const v of [{}, { v: 'other' }, { v: 'toString' }, ['x'], [], { ref: 9 }]) assert.equal(parseEvalValue(v), undefined, JSON.stringify(v))
        })

    })

})
