// 鍵盤表（美式配置）：把鍵名展開為按鍵事件之各欄，只供外掛驅動使用
//
// Playwright 驅動由 playwright-core 自己展開；本表與其規則相同，同一鍵名於兩種驅動使頁面收到相同之事件。升級 w-playwright 時須重查（帳本 PLG-07）

// [code, keyCode, key, { shiftKey, shiftKeyCode, text, location }]
// key 為單一字元者，打出之文字即為該字元；左右各有一個之修飾鍵，keyCode 不分左右（頁面所見者）
const KEYS = [
    ['Escape', 27, 'Escape'],
    ...Array.from({ length: 12 }, (_, i) => [`F${i + 1}`, 112 + i, `F${i + 1}`]),
    ['Backquote', 192, '`', { shiftKey: '~' }],
    ...[...')!@#$%^&*('].map((c, i) => [`Digit${i}`, 48 + i, `${i}`, { shiftKey: c }]),
    ['Minus', 189, '-', { shiftKey: '_' }],
    ['Equal', 187, '=', { shiftKey: '+' }],
    ['Backslash', 220, '\\', { shiftKey: '|' }],
    ['Backspace', 8, 'Backspace'],
    ['Tab', 9, 'Tab'],
    ...[...'abcdefghijklmnopqrstuvwxyz'].map((c, i) => [`Key${c.toUpperCase()}`, 65 + i, c, { shiftKey: c.toUpperCase() }]),
    ['BracketLeft', 219, '[', { shiftKey: '{' }],
    ['BracketRight', 221, ']', { shiftKey: '}' }],
    ['CapsLock', 20, 'CapsLock'],
    ['Semicolon', 186, ';', { shiftKey: ':' }],
    ['Quote', 222, '\'', { shiftKey: '"' }],
    ['Enter', 13, 'Enter', { text: '\r' }],
    ['Comma', 188, ',', { shiftKey: '<' }],
    ['Period', 190, '.', { shiftKey: '>' }],
    ['Slash', 191, '/', { shiftKey: '?' }],
    ['Space', 32, ' '],
    ['ShiftLeft', 16, 'Shift', { location: 1 }],
    ['ShiftRight', 16, 'Shift', { location: 2 }],
    ['ControlLeft', 17, 'Control', { location: 1 }],
    ['ControlRight', 17, 'Control', { location: 2 }],
    ['AltLeft', 18, 'Alt', { location: 1 }],
    ['AltRight', 18, 'Alt', { location: 2 }],
    ['AltGraph', 225, 'AltGraph'],
    ['MetaLeft', 91, 'Meta', { location: 1 }],
    ['MetaRight', 92, 'Meta', { location: 2 }],
    ['ContextMenu', 93, 'ContextMenu'],
    ['PrintScreen', 44, 'PrintScreen'],
    ['ScrollLock', 145, 'ScrollLock'],
    ['Pause', 19, 'Pause'],
    ['PageUp', 33, 'PageUp'],
    ['PageDown', 34, 'PageDown'],
    ['Insert', 45, 'Insert'],
    ['Delete', 46, 'Delete'],
    ['Home', 36, 'Home'],
    ['End', 35, 'End'],
    ['ArrowLeft', 37, 'ArrowLeft'],
    ['ArrowUp', 38, 'ArrowUp'],
    ['ArrowRight', 39, 'ArrowRight'],
    ['ArrowDown', 40, 'ArrowDown'],
    ['AudioVolumeMute', 173, 'AudioVolumeMute'],
    ['AudioVolumeDown', 174, 'AudioVolumeDown'],
    ['AudioVolumeUp', 175, 'AudioVolumeUp'],
    ['MediaTrackNext', 176, 'MediaTrackNext'],
    ['MediaTrackPrevious', 177, 'MediaTrackPrevious'],
    ['MediaPlayPause', 179, 'MediaPlayPause'],
    ['NumLock', 144, 'NumLock'],
    ['NumpadDivide', 111, '/', { location: 3 }],
    ['NumpadMultiply', 106, '*', { location: 3 }],
    ['NumpadSubtract', 109, '-', { location: 3 }],
    ['NumpadAdd', 107, '+', { location: 3 }],
    ...[
        [0, 45, 'Insert'], [1, 35, 'End'], [2, 40, 'ArrowDown'], [3, 34, 'PageDown'], [4, 37, 'ArrowLeft'],
        [5, 12, 'Clear'], [6, 39, 'ArrowRight'], [7, 36, 'Home'], [8, 38, 'ArrowUp'], [9, 33, 'PageUp'],
    ].map(([n, keyCode, key]) => [`Numpad${n}`, keyCode, key, { shiftKey: `${n}`, shiftKeyCode: 96 + n, location: 3 }]),
    ['NumpadDecimal', 46, 'Delete', { shiftKey: '.', shiftKeyCode: 110, location: 3 }],
    ['NumpadEnter', 13, 'Enter', { text: '\r', location: 3 }],
]

// 鍵名之別名：不分左右之修飾鍵為左邊那一個；換行為 Enter
const ALIASES = {
    'Shift': 'ShiftLeft',
    'Control': 'ControlLeft',
    'Alt': 'AltLeft',
    'Meta': 'MetaLeft',
    '\n': 'Enter',
    '\r': 'Enter',
}

// 鍵名 → { base, shifted }。以 code 為鍵名者隨 Shift 改變（KeyA → a 或 A），以字元為鍵名者恆為該字元（a、A）
function buildLayout() {
    const r = new Map()
    for (const [code, keyCode, key, o = {}] of KEYS) {
        const { shiftKey, shiftKeyCode = keyCode, location = 0, text = key.length === 1 ? key : '' } = o
        const base = { key, code, keyCode, location, text }
        const shifted = shiftKey ? { ...base, key: shiftKey, text: shiftKey, keyCode: shiftKeyCode } : null
        r.set(code, { base, shifted })
        if (location !== 0) continue // 數字鍵盤之字元不登錄：同一字元以主鍵盤者為準
        if (key.length === 1) r.set(key, { base, shifted: null })
        if (shifted) r.set(shiftKey, { base: shifted, shifted: null })
    }
    for (const [alias, code] of Object.entries(ALIASES)) r.set(alias, { base: r.get(code).base, shifted: null })
    return r
}

const LAYOUT = buildLayout()

// 修飾鍵之遮罩值，即瀏覽器輸入事件所用者
export const MODIFIERS = { Alt: 1, Control: 2, Meta: 4, Shift: 8 }

/**
 * 此鍵名是否在表上；`type` 逐字判斷：在表上者以按鍵送出，其餘直接送入文字
 *
 * @param {String} name 鍵名或單一字元
 * @returns {Boolean}
 */
export function hasKey(name) {
    return LAYOUT.has(name)
}

/**
 * 展開一個鍵名
 *
 * @param {String} name 鍵名（如 `Enter`、`KeyA`、`a`）或 `ControlOrMeta`
 * @param {Set<String>} mods 目前按住之修飾鍵名稱
 * @param {Boolean} isMac 瀏覽器所在之電腦是否為 macOS，決定 `ControlOrMeta` 為何者
 * @returns {{key: String, code: String, keyCode: Integer, location: Integer, text: String}} text 為打出之文字，不打出文字者為空字串
 */
export function describeKey(name, mods, isMac) {
    const real = name === 'ControlOrMeta' ? (isMac ? 'Meta' : 'Control') : name
    const def = LAYOUT.get(real)
    if (!def) throw new Error(`Unknown key: "${real}"`) // 文字之開頭與 Playwright 相同，由 failInfo 歸為 VALIDATION
    const r = mods.has('Shift') && def.shifted ? def.shifted : def.base
    const isPlain = mods.size === 0 || (mods.size === 1 && mods.has('Shift'))
    return isPlain ? { ...r } : { ...r, text: '' } // 按住其他修飾鍵者為快捷鍵，不打出文字
}

// 供測試逐鍵比對
export const LAYOUT_KEYS = [...LAYOUT.keys()]
