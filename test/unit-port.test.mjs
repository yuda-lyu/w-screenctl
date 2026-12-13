// unit：監聽埠之解析（resolvePort，src/security.mjs）
//
// 規則編號：SC1（sgud/rule/rulebook.md〈PRT-01〉）。
// 優先序：環境變數 PORT > 選項 port > 7000。「未給」（undefined／null／空白字串）才往下一個來源找；
// 「給了而無效」一律以 code 為 SCREENCTL_CONFIG 之錯誤拒絕啟動（修前：不合者靜默改用 7000——使用者以為在 8080，實際在 7000）。
// 用途判準採 wsemi 之 'port'（1~65535）：不採 'listenPort'（接受 0＝由作業系統配發），因 token 檔、操作紀錄檔之預設檔名含埠號，
// 埠號須於啟動前確定（見 README〈升級說明〉）。
//
// 以命名空間匯入：修前尚無 resolvePort 時，各案以 TypeError 紅（載入面紅），不使整檔無法載入。

import assert from 'node:assert/strict'
import * as sec from '../src/security.mjs'

const resolvePort = (...a) => sec.resolvePort(...a)

// 斷言：以 SCREENCTL_CONFIG 拒絕啟動，且訊息為固定前綴（「refusing to start:」）並指出是哪個來源之埠號
function assertRefuse(fn, srcName, label) {
    let err = null
    try {
        fn()
    }
    catch (e) {
        err = e
    }
    assert.ok(err !== null, `${label}: 應拒絕啟動卻回傳了值`)
    assert.ok(err instanceof Error, `${label}: 應丟出 Error`)
    assert.equal(err.code, 'SCREENCTL_CONFIG', `${label}: code 應為 SCREENCTL_CONFIG（實際 ${err.code}：${err.message}）`)
    assert.ok(err.message.startsWith('refusing to start: '), `${label}: 訊息應以 "refusing to start: " 起首（實際 ${err.message}）`)
    assert.ok(err.message.includes(srcName), `${label}: 訊息應指出來源 ${srcName}（實際 ${err.message}）`)
    assert.ok(/1 to 65535/.test(err.message), `${label}: 訊息應載明範圍 1 to 65535（實際 ${err.message}）`)
}

describe('unit-port：resolvePort', function() {

    describe('優先序與預設', function() {

        it('皆未給 → 7000（spec：預設 7000）', function() {
            assert.equal(resolvePort(undefined, undefined), 7000)
            assert.equal(resolvePort(null, null), 7000)
            assert.equal(resolvePort(undefined, ''), 7000)
        })

        it('只給選項 → 選項', function() {
            assert.equal(resolvePort(8080, undefined), 8080)
        })

        it('只給環境變數 → 環境變數（字串轉為整數）', function() {
            const r = resolvePort(undefined, '8081')
            assert.equal(r, 8081)
            assert.equal(typeof r, 'number')
        })

        it('兩者皆給 → 環境變數優先（spec：env PORT > opt.port）', function() {
            assert.equal(resolvePort(8080, '8081'), 8081)
        })

        it('「未給」之判定：null、空字串、空白字串往下一個來源（不是無效）', function() {
            for (const v of [undefined, null, '', '   ', '\t']) {
                assert.equal(resolvePort(8080, v), 8080, `env=${JSON.stringify(v)} 應視為未給`)
                assert.equal(resolvePort(v, '8081'), 8081, `opt=${JSON.stringify(v)} 應視為未給`)
                assert.equal(resolvePort(v, v), 7000, `兩者皆 ${JSON.stringify(v)} 應用預設`)
            }
        })

        it('假值不是「未給」：選項 0、false、NaN 為給了而無效（拒啟，不改用預設 7000）', function() {
            for (const v of [0, false, NaN]) {
                assertRefuse(() => resolvePort(v, undefined), 'port', `opt=${String(v)}`)
                assertRefuse(() => resolvePort(v, ''), 'port', `opt=${String(v)}、env 空字串（視為未給）`)
            }
        })
    })

    describe('有效值', function() {

        it('邊界 1 與 65535（含端點）', function() {
            assert.equal(resolvePort(1, undefined), 1)
            assert.equal(resolvePort(65535, undefined), 65535)
            assert.equal(resolvePort(undefined, '1'), 1)
            assert.equal(resolvePort(undefined, '65535'), 65535)
        })

        it('十進位數字字串（含前後空白）', function() {
            assert.equal(resolvePort('8080', undefined), 8080)
            assert.equal(resolvePort(' 8080 ', undefined), 8080)
            assert.equal(resolvePort(undefined, ' 8081 '), 8081)
        })
    })

    describe('給了而無效 → SCREENCTL_CONFIG 拒啟（修前：靜默改用 7000）', function() {

        // 每個無效值於「選項」與「環境變數」兩個來源各驗一次；環境變數無效時不得退回選項（env 已給）
        const BAD = [
            ['0（port 不含 0：token 檔與紀錄檔之預設檔名含埠號）', 0, '0'],
            ['65536（超界）', 65536, '65536'],
            ['-1', -1, '-1'],
            ['小數', 8080.5, '8080.5'],
            ['非數字字串', 'abc', 'abc'],
            ['數字後接雜字', '8080abc', '8080abc'],
            ['十六進位寫法', '0x1F90', '0x1F90'],
            ['Infinity', Infinity, 'Infinity'],
            ['全形數字', '８０８０', '８０８０'],
        ]

        for (const [name, optVal, envVal] of BAD) {
            it(`選項 port＝${name}`, function() {
                assertRefuse(() => resolvePort(optVal, undefined), 'port', name)
            })

            it(`環境變數 PORT＝${name}（env 已給：不退回選項，也不退回預設）`, function() {
                assertRefuse(() => resolvePort(8080, envVal), 'PORT', name)
            })
        }

        it('非字串非數字之型別（布林、陣列、物件、函式）一律拒', function() {
            for (const v of [true, [8080], { a: 1 }, () => 8080]) {
                assertRefuse(() => resolvePort(v, undefined), 'port', typeof v)
            }
        })

        it('選項無效、環境變數有效 → 環境變數優先，不檢查被覆蓋之選項（維持既有「env PORT 優先」）', function() {
            assert.equal(resolvePort('abc', '8081'), 8081)
        })

        it('訊息不內插輸入值（輸入可能含機敏內容）', function() {
            const secret = 'S3cr3t-Value-ZZZ'
            let err = null
            try {
                resolvePort(secret, undefined)
            }
            catch (e) {
                err = e
            }
            assert.ok(err !== null)
            assert.ok(!err.message.includes(secret), `訊息含輸入值: ${err.message}`)
        })
    })
})
