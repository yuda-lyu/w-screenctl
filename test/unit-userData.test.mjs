// unit：Chrome user data 資料夾之解析（resolveUserData，src/security.mjs）
//
// 規則：sgud/rule/rulebook.md〈UDD-01〉（缺陷編號 SC-n2）。
// 優先序：環境變數 CHROME_USER_DATA > 選項 fdUserData > ./user_data。此夾由 Chrome 寫入，屬寫入目標：
// 選項只有 undefined、null 為「未給」；給了而無效（非字串、空字串、純空白、含 NUL 字元）以 code 為 SCREENCTL_CONFIG 之錯誤拒絕啟動
// （修前：非字串靜默改用預設夾、純空白與含 NUL 照用）。環境變數為空字串或純空白視為未給；已給時不檢查被覆蓋之選項。
//
// 以命名空間匯入：修前尚無 resolveUserData 時，各案以 TypeError 紅（載入面紅），不使整檔無法載入。

import assert from 'node:assert/strict'
import * as sec from '../src/security.mjs'

const resolveUserData = (...a) => sec.resolveUserData(...a)

const DFLT = './user_data'
const EMPTY = 'refusing to start: invalid fdUserData: must be a non-empty string'
const BLANK = 'refusing to start: invalid fdUserData: must be a non-blank string'
const NUL = 'refusing to start: invalid fdUserData: must not contain a NUL character'

// 選項之值與應然：use＝採用之路徑（原字串），deny＝拒絕啟動之完整訊息
const OPTS = [
    ['undefined（未給）', undefined, { use: DFLT }],
    ['null（未給）', null, { use: DFLT }],
    ['空字串', '', { deny: EMPTY }],
    ['三個半形空白', '   ', { deny: BLANK }],
    ['全形空白', '\u3000', { deny: BLANK }],
    ['含 NUL 字元', 'S3cr3t-dir\0b', { deny: NUL }],
    ['數字 123', 123, { deny: EMPTY }],
    ['數字 0', 0, { deny: EMPTY }],
    ['true', true, { deny: EMPTY }],
    ['false', false, { deny: EMPTY }],
    ['空陣列', [], { deny: EMPTY }],
    ['陣列', ['S3cr3t-dir'], { deny: EMPTY }],
    ['空物件', {}, { deny: EMPTY }],
    ['相對路徑', './ud', { use: './ud' }],
    ['相對路徑含 ..', '../a/../ud', { use: '../a/../ud' }],
    ['絕對路徑', 'C:/x/ud', { use: 'C:/x/ud' }],
    ['絕對路徑（POSIX）', '/var/ud', { use: '/var/ud' }],
    ['尾端分隔字元 /', 'C:/x/ud/', { use: 'C:/x/ud/' }],
    ['尾端分隔字元 \\', 'C:\\x\\ud\\', { use: 'C:\\x\\ud\\' }],
    ['上層 ..', '..', { use: '..' }],
    ['磁碟根', 'C:/', { use: 'C:/' }],
    ['前後帶空白之路徑（原字串，不修剪）', ' ud ', { use: ' ud ' }],
]

// 環境變數之值：given＝視為已給
const ENVS = [
    ['未設', undefined, false],
    ['空字串', '', false],
    ['純空白', '   ', false],
    ['全形空白', '\u3000', false],
    ['有效路徑', './env-ud/', true],
]

function assertDeny(optVal, envVal, message, label) {
    let err = null
    let got
    try {
        got = resolveUserData(optVal, envVal)
    }
    catch (e) {
        err = e
    }
    assert.ok(err !== null, `${label}: 應拒絕啟動卻回傳 ${JSON.stringify(got)}`)
    assert.ok(err instanceof Error, `${label}: 應丟出 Error`)
    assert.equal(err.code, 'SCREENCTL_CONFIG', `${label}: ${err.code}：${err.message}`)
    assert.equal(err.message, message, label)
    // 訊息不含傳入值（空字串、空陣列之文字為空，無從比對）
    const shown = String(optVal)
    if (shown !== '') assert.ok(!err.message.includes(shown), `${label}: 訊息含傳入值`)
    assert.ok(!err.message.includes('S3cr3t'), `${label}: 訊息含傳入值之片段`)
}

describe('unit-userData：resolveUserData', function() {

    for (const [en, ev, given] of ENVS) {
        describe(`環境變數 CHROME_USER_DATA＝${en}（${given ? '已給：採用，不檢查選項' : '視為未給：看選項'}）`, function() {
            for (const [on, ov, want] of OPTS) {
                if (given) {
                    it(`[SC-n2] 選項為${on} → 環境變數之值（原字串）`, function() {
                        assert.equal(resolveUserData(ov, ev), ev)
                    })
                }
                else if (want.deny) {
                    it(`[SC-n2] 選項為${on} → 拒絕啟動`, function() {
                        assertDeny(ov, ev, want.deny, on)
                    })
                }
                else {
                    it(`[SC-n2] 選項為${on} → ${JSON.stringify(want.use)}`, function() {
                        assert.equal(resolveUserData(ov, ev), want.use)
                    })
                }
            }
        })
    }

})
