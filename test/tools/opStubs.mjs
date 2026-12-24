// 測試輔助：全部操作路由之一覽，與系統後端、Chrome 管理器之替身（不操作桌面、不起瀏覽器）
//
// OPS 之時限、名額類別為規格值（帳本 LANE-01、LIMIT-01），寫死於此，不取自 src
import { guard } from './respTap.mjs'

const op = (method, path, lane, stub, ms, body, name = path.slice(1)) => ({ method, path, lane, stub, ms, body, name })

/**
 * 18 條操作路由（20 條扣除 GET /health 與 GET /chrome）
 * stub：處理函數最先呼叫之替身；ms：時限；name：逾時文字中之名稱
 */
export const OPS = [
    op('POST', '/chrome/open', 'lifecycle', 'open', 120000, {}),
    op('DELETE', '/chrome', 'lifecycle', 'close', 120000, undefined, 'chrome/delete'),
    op('POST', '/chrome/screenshot', 'page', 'page.screenshot', 10000, undefined),
    op('POST', '/chrome/navigate', 'page', 'page.goto', 20000, { url: 'https://example.com/' }),
    op('POST', '/chrome/evaluate', 'page', 'page.evaluate', 5000, { script: '1+1' }, 'evaluate'), // 內部之 5000 先到期
    op('POST', '/chrome/mouse/click', 'pageInput', 'mouse.click', 10000, { x: 1, y: 2 }),
    op('POST', '/chrome/mouse/dblclick', 'pageInput', 'mouse.dblclick', 10000, { x: 1, y: 2 }),
    op('POST', '/chrome/mouse/drag', 'pageInput', 'mouse.move', 10000, { fromX: 1, fromY: 2, toX: 3, toY: 4 }),
    op('POST', '/chrome/mouse/scroll', 'pageInput', 'mouse.move', 10000, { x: 1, y: 2, direction: 'down' }),
    op('POST', '/chrome/keyboard/key', 'pageInput', 'keyboard.press', 10000, { keys: 'Enter' }),
    op('POST', '/chrome/keyboard/type', 'pageInput', 'keyboard.type', 10090, { text: 'abc' }), // 10000 + 30 × 3
    op('POST', '/screenshot', 'systemScreenshot', 'backend.screenshot', 30000, {}),
    op('POST', '/mouse/click', 'systemInput', 'backend.mouseClick', 30000, { x: 1, y: 2 }),
    op('POST', '/mouse/dblclick', 'systemInput', 'backend.mouseDblClick', 30000, { x: 1, y: 2 }),
    op('POST', '/mouse/drag', 'systemInput', 'backend.mouseDrag', 30000, { fromX: 1, fromY: 2, toX: 3, toY: 4 }),
    op('POST', '/mouse/scroll', 'systemInput', 'backend.mouseScroll', 30000, { x: 1, y: 2, direction: 'down' }),
    op('POST', '/keyboard/key', 'systemInput', 'backend.keyboardKey', 30000, { keys: 'Enter' }),
    op('POST', '/keyboard/type', 'systemInput', 'backend.keyboardType', 30300, { text: 'abc' }), // 30000 + 100 × 3
]

export const opOf = (path, method = 'POST') => OPS.find((o) => o.path === path && o.method === method)

const DEFAULTS = {
    'open': { state: 'open', url: 'about:blank', reused: false, gotoOk: true, gotoError: null },
    'close': { closed: true },
    'shutdown': { shutdown: true },
    'page.screenshot': Buffer.from('QUFB', 'base64'),
    'backend.screenshot': 'QUFB',
}

/**
 * 替身：每次呼叫記入 calls（[名稱, ...引數]），行為由 st.impl(名稱, ...引數) 決定（回傳 undefined 即用預設之成功結果）
 *
 * @returns {{calls: Array, names: Function, impl: Function|null, open: Boolean, waitCalls: Function, backend: Object, chromeManager: Object}}
 */
export function genStubs() {
    const calls = []
    let waiters = []
    const st = {
        calls,
        names: () => calls.map((c) => c[0]),
        impl: null,
        open: true, // Chrome 是否開啟
        /** 等到替身總共被呼叫 n 次 */
        waitCalls: (n) => guard(new Promise((resolve) => {
            if (calls.length >= n) resolve()
            else waiters.push({ n, resolve })
        }), `替身之呼叫未達 ${n} 次（目前：${calls.map((c) => c[0]).join('、')}）`),
        reset: () => {
            calls.length = 0
            waiters = []
            st.impl = null
            st.open = true
        },
    }
    const fn = (name) => (...args) => {
        calls.push([name, ...args])
        const ready = waiters.filter((w) => calls.length >= w.n)
        waiters = waiters.filter((w) => calls.length < w.n)
        for (const w of ready) w.resolve()
        const r = st.impl ? st.impl(name, ...args) : undefined
        return Promise.resolve(r).then((v) => (v === undefined ? DEFAULTS[name] : v))
    }
    const all = (prefix, keys) => Object.fromEntries(keys.map((k) => [k, fn(`${prefix}.${k}`)]))

    const page = {
        url: () => 'about:blank',
        ...all('page', ['goto', 'screenshot', 'evaluate']),
        mouse: all('mouse', ['click', 'dblclick', 'move', 'down', 'up', 'wheel']),
        keyboard: all('keyboard', ['press', 'type', 'up']),
    }
    st.backend = {
        ...all('backend', ['screenshot', 'mouseClick', 'mouseDblClick', 'mouseDrag', 'mouseScroll', 'keyboardKey', 'keyboardType']),
        getMemoryInfo: async () => null,
    }
    st.chromeManager = {
        isOpen: () => st.open,
        snapshot: () => ({ state: st.open ? 'open' : 'closed' }),
        withPage: async (f) => {
            if (!st.open) throw Object.assign(new Error('chrome closed'), { chromeState: 'closed' })
            return f({ page })
        },
        open: fn('open'),
        close: fn('close'),
        shutdown: fn('shutdown'),
    }
    return st
}
