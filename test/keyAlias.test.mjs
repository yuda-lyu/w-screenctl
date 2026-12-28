import assert from 'node:assert/strict'
import fs from 'node:fs'
import * as ka from '../src/util/keyAlias.mjs'

const { normalizeKey } = ka
const isKnownKeys = (s) => ka.isKnownKeys(s) // 以命名空間取用：改前版沒有此匯出時，只有用到之案轉紅

describe('normalizeKey', () => {

    describe('Enter / Return alias', () => {
        it('Enter -> Return', () => assert.equal(normalizeKey('Enter'), 'Return'))
        it('enter -> Return', () => assert.equal(normalizeKey('enter'), 'Return'))
        it('RETURN -> Return', () => assert.equal(normalizeKey('RETURN'), 'Return'))
        it('Return idempotent', () => assert.equal(normalizeKey('Return'), 'Return'))
    })

    describe('其他特殊鍵 alias', () => {
        it('Esc -> Escape', () => assert.equal(normalizeKey('Esc'), 'Escape'))
        it('Del -> Delete', () => assert.equal(normalizeKey('Del'), 'Delete'))
        it('Backspace -> BackSpace', () => assert.equal(normalizeKey('Backspace'), 'BackSpace'))
        it('PageUp -> Page_Up', () => assert.equal(normalizeKey('PageUp'), 'Page_Up'))
        it('pgdn -> Page_Down', () => assert.equal(normalizeKey('pgdn'), 'Page_Down'))
        it('SPACE -> space', () => assert.equal(normalizeKey('SPACE'), 'space'))
        it('CapsLock -> Caps_Lock', () => assert.equal(normalizeKey('CapsLock'), 'Caps_Lock'))
        it('PrintScreen -> Print', () => assert.equal(normalizeKey('PrintScreen'), 'Print'))
    })

    describe('修飾鍵 alias', () => {
        it('Control -> ctrl', () => assert.equal(normalizeKey('Control'), 'ctrl'))
        it('CTRL -> ctrl', () => assert.equal(normalizeKey('CTRL'), 'ctrl'))
        it('Meta -> super', () => assert.equal(normalizeKey('Meta'), 'super'))
        it('Win -> super', () => assert.equal(normalizeKey('Win'), 'super'))
        it('Control_L -> ctrl', () => assert.equal(normalizeKey('Control_L'), 'ctrl'))
    })

    describe('組合鍵', () => {
        it('Ctrl+Enter -> ctrl+Return', () => assert.equal(normalizeKey('Ctrl+Enter'), 'ctrl+Return'))
        it('Control+v -> ctrl+v (Playwright 風格)', () =>
            assert.equal(normalizeKey('Control+v'), 'ctrl+v'))
        it('CTRL+SHIFT+t -> ctrl+shift+t', () =>
            assert.equal(normalizeKey('CTRL+SHIFT+t'), 'ctrl+shift+t'))
        it('alt+F4 idempotent', () => assert.equal(normalizeKey('alt+F4'), 'alt+F4'))
        it('alt+f4 -> alt+F4', () => assert.equal(normalizeKey('alt+f4'), 'alt+F4'))
        it('super+l idempotent', () => assert.equal(normalizeKey('super+l'), 'super+l'))
        it('Win+r -> super+r', () => assert.equal(normalizeKey('Win+r'), 'super+r'))
    })

    describe('F 鍵', () => {
        it('F5 idempotent', () => assert.equal(normalizeKey('F5'), 'F5'))
        it('f12 -> F12', () => assert.equal(normalizeKey('f12'), 'F12'))
        it('F24 idempotent', () => assert.equal(normalizeKey('F24'), 'F24'))
    })

    describe('passthrough（未知 / 單字元）', () => {
        it('a -> a', () => assert.equal(normalizeKey('a'), 'a'))
        it('A -> A (保留大小寫，xdotool 接受)', () => assert.equal(normalizeKey('A'), 'A'))
        it('1 -> 1', () => assert.equal(normalizeKey('1'), '1'))
        it('plus -> plus (X11 keysym 名稱原樣)', () => assert.equal(normalizeKey('plus'), 'plus'))
        it('unknown_key -> unknown_key', () =>
            assert.equal(normalizeKey('unknown_key'), 'unknown_key'))
    })

    // SC-D1：別名表以自有鍵查詢（Object.hasOwn）。修前以 ALIAS[lower] 真值判斷，Object.prototype 上之同名屬性被當成別名，
    // 傳出函式或物件（constructor → function Object()、__proto__ → [object Object]）而非原字串，送進 xdotool 成為亂碼鍵名
    describe('SC-D1 與 Object.prototype 屬性同名之鍵名：原樣傳出', () => {
        const NAMES = Object.getOwnPropertyNames(Object.prototype)

        it('[前提] 測試涵蓋 constructor、__proto__、toString 等 Object.prototype 之全部自有屬性名（至少 10 個）', () => {
            assert.ok(NAMES.length >= 10, NAMES.join(','))
            for (const k of ['constructor', '__proto__', 'toString', 'hasOwnProperty', 'valueOf']) assert.ok(NAMES.includes(k), k)
        })

        it('constructor／__proto__／toString 逐字原樣傳出（保留原大小寫，不轉小寫、不傳出函式或物件）', () => {
            for (const k of ['constructor', '__proto__', 'toString', 'Constructor', 'TOSTRING', 'ToString', '__PROTO__']) {
                const r = normalizeKey(k)
                assert.equal(typeof r, 'string', `${k} → ${typeof r}`)
                assert.equal(r, k)
            }
        })

        it('Object.prototype 全部自有屬性名皆原樣傳出（含大小寫變體）', () => {
            for (const k of NAMES) {
                for (const v of [k, k.toUpperCase(), k[0].toUpperCase() + k.slice(1)]) {
                    assert.equal(normalizeKey(v), v, v)
                }
            }
        })

        it('組合鍵中之該類 token 同樣原樣傳出，其餘 token 照常正規化', () => {
            assert.equal(normalizeKey('Ctrl+constructor'), 'ctrl+constructor')
            assert.equal(normalizeKey('toString+Enter'), 'toString+Return')
            assert.equal(normalizeKey('alt+__proto__+f5'), 'alt+__proto__+F5')
        })

        it('真正之別名不受影響（對照）：enter／esc／win', () => {
            assert.equal(normalizeKey('enter'), 'Return')
            assert.equal(normalizeKey('esc'), 'Escape')
            assert.equal(normalizeKey('win'), 'super')
        })
    })

    describe('isKnownKeys：系統級按鍵可用之鍵名（兩平台同一份判定）', () => {
        // README 3.3〈鍵名〉所列之全部寫法；與 README 之一致由下一案核對
        const MODS = ['ctrl', 'Control', 'Control_L', 'Control_R', 'shift', 'Shift', 'Shift_L', 'Shift_R', 'alt', 'Alt', 'Alt_L', 'Alt_R', 'super', 'Super', 'Super_L', 'Super_R', 'Meta', 'Win']
        const NAMES = ['Return', 'Enter', 'Escape', 'Esc', 'Tab', 'space', 'BackSpace', 'Delete', 'Del', 'Insert', 'Ins', 'Home', 'End', 'Up', 'Down', 'Left', 'Right', 'Page_Up', 'PageUp', 'pgup', 'Prior', 'Page_Down', 'PageDown', 'pgdn', 'Next', 'Caps_Lock', 'CapsLock', 'Num_Lock', 'NumLock', 'Scroll_Lock', 'ScrollLock', 'Print', 'PrintScreen', 'Pause', ...Array.from({ length: 24 }, (_, i) => `F${i + 1}`)]

        it('KEY-02 所列之鍵名與修飾鍵（大小寫不拘），單獨或接於修飾鍵之後 → true', () => {
            for (const k of [...MODS, ...NAMES]) {
                for (const s of [k, k.toLowerCase(), k.toUpperCase(), `ctrl+${k}`, `Win + shift + ${k}`]) assert.equal(isKnownKeys(s), true, s)
            }
        })

        it('KEY-02 KEY_NAMES（供操作紀錄判定具名鍵）恰為所列之全部寫法（小寫）', () => {
            assert.deepEqual([...(ka.KEY_NAMES ?? [])].sort(), [...new Set([...MODS, ...NAMES].map((k) => k.toLowerCase()))].sort())
        })

        it('KEY-02 README 之鍵名表含全部所列之寫法', () => {
            const md = fs.readFileSync(new URL('../README.md', import.meta.url), 'utf8')
            const i = md.indexOf('##### `/keyboard/key`')
            const sec = md.slice(i, md.indexOf('##### `/keyboard/type`', i)).toLowerCase()
            const listed = new Set([...sec.matchAll(/`([^`\n]+)`/g)].map((m) => m[1]))
            const miss = [...MODS, ...NAMES].filter((k) => !/^F\d+$/.test(k) && !listed.has(k.toLowerCase()))
            assert.deepEqual(miss, [])
        })

        it('KEY-02 單一可印字元（字母、數字、標點、非 ASCII）→ true', () => {
            for (const c of ['a', 'Z', '0', '-', '=', '.', '/', '[', '\\', '`', '#', '{', 'é', '中']) {
                for (const s of [c, `ctrl+${c}`, `ctrl+shift+${c}`]) assert.equal(isKnownKeys(s), true, s)
            }
        })

        it('KEY-02 不認得之名稱、未列入之平台專屬名稱、鍵碼 → false', () => {
            for (const s of ['notakey', 'ctrl+notakey', 'plus', 'minus', 'KP_1', 'XF86AudioMute', 'AppsKey', 'Volume_Up', 'F0', 'F25', '38', 'constructor', '__proto__', 'toString', 'ctrl+hasOwnProperty', 'ab', '😀', 'Return x']) {
                assert.equal(isKnownKeys(s), false, s)
            }
        })

        it('KEY-02 修飾鍵之位置不是修飾鍵、空段、控制字元、空白、半個代理對 → false', () => {
            for (const s of ['a+b', 'Return+a', 'ctrl+a+b', 'notakey+a', '', ' ', '+', 'ctrl+', '+a', 'ctrl++', 'ctrl++a', '\u0007', '\u200b', '\u00a0', '\ud83d']) {
                assert.equal(isKnownKeys(s), false, JSON.stringify(s))
            }
        })
    })

    describe('容錯', () => {
        it('空白被 trim', () => assert.equal(normalizeKey('ctrl + Enter'), 'ctrl+Return'))
        it('null 拋 TypeError', () => assert.throws(() => normalizeKey(null), TypeError))
        it('undefined 拋 TypeError', () => assert.throws(() => normalizeKey(undefined), TypeError))
        it('number 拋 TypeError', () => assert.throws(() => normalizeKey(123), TypeError))
        it('空字串維持原樣', () => assert.equal(normalizeKey(''), ''))
    })

})
