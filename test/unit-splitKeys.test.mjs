// unit：src/util/splitKeys.mjs（頁面級組合鍵切為各鍵；帳本 LIMIT-01 之補做放開）
//
// spec：切法與 Playwright 之 keyboard.press 相同——逐字元讀取，遇 + 且目前之鍵名非空即切開，否則併入鍵名。期望值為本檔寫死，不取自 src。

import assert from 'node:assert/strict'
import splitKeys from '../src/util/splitKeys.mjs'

describe('unit-splitKeys', () => {

    for (const [keys, want] of [
        ['a', ['a']],
        ['Enterr', ['Enterr']],
        ['Control+a', ['Control', 'a']],
        ['Shift+a+abc', ['Shift', 'a', 'abc']],
        ['+', ['+']], // + 本身是鍵名
        ['Control++', ['Control', '+']],
        ['Shift+Control++', ['Shift', 'Control', '+']],
        ['a+', ['a', '']], // 末鍵為空字串：不認得之鍵名，由 Playwright 拒絕
        ['+a', ['+a']],
        ['++', ['+', '']],
        ['a b', ['a b']], // 空白不切、不去除
        ['密+😀', ['密', '😀']],
        ['', ['']],
    ]) {
        it(`${JSON.stringify(keys)} → ${JSON.stringify(want)}`, () => assert.deepEqual(splitKeys(keys), want))
    }

})
