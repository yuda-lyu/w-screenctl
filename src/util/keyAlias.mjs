// 把 caller 任意風格的按鍵組合，正規化為 xdotool 標準寫法。
//   - 修飾鍵 → 小寫（ctrl / shift / alt / super）
//   - 特殊鍵 → X11 keysym 標準（Return / BackSpace / Page_Up / space ...）
//   - F1~F24 → 大寫 F + 數字
//   - 單字元、未知 token → 原樣傳出（未知者於 /keyboard/key 之驗證即以 isKnownKeys 擋下）
// 正規化後的字串送入 backend 兩邊都通：
//   linux: 餵給 xdotool key（標點等單一字元由 bkLinux 改寫為 U<碼點>）
//   win32: 餵給 w-mousekey sendCombo（內部 lowercase 後查表，相容）

const ALIAS = {
    // 修飾鍵
    ctrl: 'ctrl',
    control: 'ctrl',
    control_l: 'ctrl',
    control_r: 'ctrl',
    shift: 'shift',
    shift_l: 'shift',
    shift_r: 'shift',
    alt: 'alt',
    alt_l: 'alt',
    alt_r: 'alt',
    super: 'super',
    super_l: 'super',
    super_r: 'super',
    meta: 'super',
    win: 'super',
    // 特殊鍵
    return: 'Return',
    enter: 'Return',
    escape: 'Escape',
    esc: 'Escape',
    backspace: 'BackSpace',
    delete: 'Delete',
    del: 'Delete',
    insert: 'Insert',
    ins: 'Insert',
    tab: 'Tab',
    home: 'Home',
    end: 'End',
    page_up: 'Page_Up',
    pageup: 'Page_Up',
    pgup: 'Page_Up',
    prior: 'Page_Up',
    page_down: 'Page_Down',
    pagedown: 'Page_Down',
    pgdn: 'Page_Down',
    next: 'Page_Down',
    up: 'Up',
    down: 'Down',
    left: 'Left',
    right: 'Right',
    space: 'space',
    caps_lock: 'Caps_Lock',
    capslock: 'Caps_Lock',
    num_lock: 'Num_Lock',
    numlock: 'Num_Lock',
    scroll_lock: 'Scroll_Lock',
    scrolllock: 'Scroll_Lock',
    print: 'Print',
    printscreen: 'Print',
    pause: 'Pause',
}

for (let i = 1; i <= 24; i++) {
    ALIAS[`f${i}`] = `F${i}`
}

// 全部可用之鍵名寫法（小寫；比對時不分大小寫）。操作紀錄據此判定哪些鍵名可原樣記下
export const KEY_NAMES = Object.keys(ALIAS)

function normalizeToken(t) {
    const lower = t.toLowerCase()
    // 只認 ALIAS 之自有鍵：`ALIAS[lower]` 會取到 Object.prototype 上之 constructor、__proto__、toString 等而傳出函式或物件
    if (Object.hasOwn(ALIAS, lower)) return ALIAS[lower]
    return t
}

export function normalizeKey(combo) {
    if (typeof combo !== 'string') {
        throw new TypeError(`normalizeKey: expected string, got ${combo === null ? 'null' : typeof combo}`)
    }
    return combo.split('+').map((t) => normalizeToken(t.trim())).join('+')
}

const MODIFIERS = ['ctrl', 'shift', 'alt', 'super']
const RE_CHAR = /^[^\p{C}\p{Z}]$/u // 可印之單一字元（不含控制字元、空白、半個代理對）

// 系統級按鍵是否可用：`修飾鍵+…+鍵`，修飾鍵可省略；鍵為上表所列者或單一可印字元（UTF-16 一個單位）。
// 兩平台同一份判定，於呼叫後端之前檢查：兩端之工具各有自己之鍵名，不使同一鍵名在一個平台可用、在另一個平台失敗
export function isKnownKeys(combo) {
    const parts = normalizeKey(combo).split('+')
    const key = parts.pop()
    if (!parts.every((t) => MODIFIERS.includes(t))) return false
    return Object.hasOwn(ALIAS, key.toLowerCase()) || (key.length === 1 && RE_CHAR.test(key))
}
