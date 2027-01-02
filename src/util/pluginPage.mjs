import genErr from 'wsemi/src/genErr.mjs'
import { LIMITS } from '../plugin/core/protocol.js'
import { MODIFIERS, hasKey, describeKey } from './keyLayout.mjs'
import macCommands from './macCommands.mjs'
import opLimits from './opLimits.mjs'
import parseEvalValue from './parseEvalValue.mjs'
import splitKeys from './splitKeys.mjs'


const MASK_BUTTON = { left: 1, right: 2, middle: 4 }
const MS_SHORT = 5000
const MS_EVALUATE = 6000 // 大於路由自己之 5000，使逾時之文字與 Playwright 驅動相同
const MS_RELEASE = opLimits.release

/**
 * 滑鼠之狀態，每次授權一份：事件之欄位由此算出，外掛只依次執行。鍵盤於一次操作內必全部放開，不跨操作保存
 *
 * @returns {Object}
 */
export function genInputState() {
    return { x: 0, y: 0, button: 'none', buttons: new Set() }
}

const toMask = (names, table) => [...names].reduce((r, k) => r + table[k], 0)

/**
 * 路由所用之 `page`：把 Playwright 之同名方法轉為外掛之指令，展開之規則同 playwright-core（帳本 PLG-07）
 *
 * 一個操作一份；各方法之時限自本物件建立起算，即操作之剩餘時限。
 *
 * @param {Object} opt
 * @param {Object} opt.grant 授權，見 pluginManager.mjs
 * @param {String} opt.platform 瀏覽器所在之作業系統，`mac` 為 macOS
 * @param {Function} opt.send `(op, args, ms) => Promise` 送出指令
 * @returns {Object} loadUrl, url, goto, screenshot, evaluate, mouse, keyboard
 */
export default function genPluginPage({ grant, platform, send }) {
    const t0 = performance.now()
    const isMac = platform === 'mac'
    const s = grant.input

    const readText = (r, key) => {
        if (typeof r?.[key] !== 'string') throw genErr('E_PLUGIN_FAILED', `the extension returned no ${key}`)
        return r[key]
    }

    // 剩餘時限；補做放開者於到期後仍須送出，故至少給 msMin
    const input = (events, msTotal = opLimits.of['chrome/mouse/click'](), msMin = 1) => {
        const ms = Math.max(msMin, Math.floor(msTotal - (performance.now() - t0)))
        return send('input', { events }, ms)
    }

    // ── 事件 ─────────────────────────────────────────────

    const genMouse = (type, button, clickCount) => ({
        kind: 'mouse',
        type,
        x: s.x,
        y: s.y,
        button,
        buttons: toMask(s.buttons, MASK_BUTTON),
        clickCount,
        modifiers: 0,
    })
    const moveTo = (x, y) => {
        Object.assign(s, { x, y })
        return genMouse('move', s.button, 0)
    }
    const press = (button, clickCount) => {
        s.button = button
        s.buttons.add(button)
        return genMouse('down', button, clickCount)
    }
    const release = (button, clickCount) => {
        s.button = 'none'
        s.buttons.delete(button)
        return genMouse('up', button, clickCount)
    }

    // k 為此次操作按住之鍵；先全部展開才送出，有不認得之鍵名者一個事件都不送
    const genKey = (k, type, name) => {
        const d = describeKey(name, k.mods, isMac)
        const isRepeat = type === 'down' && k.codes.has(d.code)
        const change = type === 'down' ? 'add' : 'delete'
        k.codes[change](d.code)
        if (Object.hasOwn(MODIFIERS, d.key)) k.mods[change](d.key)
        return {
            kind: 'key',
            type,
            ...d,
            text: type === 'down' ? d.text : '',
            modifiers: toMask(k.mods, MODIFIERS),
            isRepeat,
            commands: isMac && type === 'down' ? macCommands(d.code, k.mods) : [],
        }
    }
    const genPress = (k, name) => [genKey(k, 'down', name), genKey(k, 'up', name)]

    const genHeld = () => ({ mods: new Set(), codes: new Set() })

    // ── 對外 ─────────────────────────────────────────────

    return {

        url: () => grant.url,

        // 向外掛取一次目前之網址
        loadUrl: async () => {
            grant.url = readText(await send('url', {}, MS_SHORT), 'url')
        },

        goto: async (url, { timeout = 15000 } = {}) => {
            grant.url = readText(await send('navigate', { url }, timeout), 'url')
        },

        screenshot: async ({ timeout = MS_SHORT } = {}) => Buffer.from(readText(await send('screenshot', {}, timeout), 'data'), 'base64'),

        evaluate: async (script) => parseEvalValue((await send('evaluate', { script }, MS_EVALUATE))?.value),

        mouse: {
            move: (x, y) => input([moveTo(x, y)]),
            down: ({ button = 'left' } = {}) => input([press(button, 1)]),
            up: ({ button = 'left' } = {}) => input([release(button, 1)], undefined, MS_RELEASE),
            click: (x, y, { button = 'left' } = {}) => input([moveTo(x, y), press(button, 1), release(button, 1)]),
            dblclick: (x, y) => input([moveTo(x, y), press('left', 1), release('left', 1), press('left', 2), release('left', 2)]),
            wheel: (dx, dy) => input([{ kind: 'wheel', x: s.x, y: s.y, dx, dy, modifiers: 0 }]),
        },

        keyboard: {
            up: (name) => input([genKey(genHeld(), 'up', name)], undefined, MS_RELEASE),
            press: (keys) => {
                const k = genHeld()
                const mods = splitKeys(keys)
                const last = mods.pop()
                return input([
                    ...mods.map((name) => genKey(k, 'down', name)),
                    ...genPress(k, last),
                    ...mods.reverse().map((name) => genKey(k, 'up', name)),
                ])
            },
            // 逐字：在鍵盤表上者按鍵，其餘直接送入文字。分段送出，一個字之事件不拆開
            type: async (text) => {
                const ms = opLimits.of['chrome/keyboard/type']({ text })
                const k = genHeld()
                let events = []
                for (const c of text) {
                    const more = hasKey(c) ? genPress(k, c) : [{ kind: 'text', text: c }]
                    if (events.length + more.length > LIMITS.events) {
                        await input(events, ms)
                        events = []
                    }
                    events.push(...more)
                }
                if (events.length > 0) await input(events, ms)
            },
        },

    }
}
