// unit：Windows 後端（bkWin）之鍵盤——交給 w-mousekey 之內容
//
// 以替身取代 w-mousekey 之 sendString、sendCombo（bkWin 經其預設匯出物件呼叫），不起 AutoHotkey、不碰桌面，任何平台皆可跑。
// 規則見 sgud/rule/rulebook.md 之 BKL-04（換行）、KEY-02（鍵名）。

import assert from 'node:assert/strict'
import { mock } from 'node:test'
import mk from 'w-mousekey/src/mousekey.mjs'
import ks from 'w-mousekey/src/keySyntax.mjs'
import bkWin from '../src/backend/bkWin.mjs'
import * as ka from '../src/util/keyAlias.mjs'

describe('bkWin（以 w-mousekey 替身）', () => {

    let sent = []

    beforeEach(() => {
        sent = []
        for (const name of ['sendString', 'sendCombo']) {
            mock.method(mk, name, async (v) => {
                sent.push([name, v])
            })
        }
    })
    afterEach(() => mock.restoreAll())

    // 換行由 AutoHotkey 之 SendText 處理（CRLF 為一次 Enter、單獨之 CR 或 LF 各一次；未於真實桌面實測），故本端須整段原樣交出，不得先行切段或轉換
    it('BKL-04 keyboardType：換行（CRLF、CR、LF）整段一次原樣交出，不切段、不轉換', async () => {
        for (const s of ['a\r\nb', 'a\rb', 'a\nb', '\r\n', '\n\r', 'a\r\n\r\nb', '']) {
            sent = []
            await bkWin.keyboardType(s)
            assert.deepEqual(sent, [['sendString', s]], JSON.stringify(s))
        }
    })

    it('KEY-02 keyboardKey：通過判定之鍵名，w-mousekey 之語法皆收（不會進到後端才被拒）', async () => {
        const mains = ['Enter', 'Esc', 'Tab', 'space', 'Backspace', 'Del', 'Ins', 'Home', 'End', 'Up', 'pgup', 'pgdn', 'CapsLock', 'NumLock', 'ScrollLock', 'PrintScreen', 'Pause', 'F1', 'F24', 'ctrl', 'Win', 'a', '-', '=', '\\', '中']
        for (const k of mains) {
            for (const s of [k, `Control+${k}`, `alt+Shift+${k}`]) {
                assert.equal(ka.isKnownKeys(s), true, `[前提] ${s}`)
                sent = []
                await bkWin.keyboardKey(ka.normalizeKey(s))
                assert.equal(sent.length, 1)
                assert.doesNotThrow(() => ks.xdotoolToAhk(sent[0][1]), s)
            }
        }
    })
})
