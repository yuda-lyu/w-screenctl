// unit：Linux 後端（bkLinux）
//
// 以 execCli 替身（createBkLinux 注入）驗證，不起任何外部程式、不碰桌面，Windows 上也能跑。
// 真正經 wsemi execCli 與假冒之 xdotool 執行檔走一遍之接縫案在 api-bkLinux.test.mjs。
// 每條 it 之 [規則] 對應 sgud/rule/rulebook.md 之規則編號（SC-D1～D6 為 sc1034 之缺陷編號）。
//
// 具名匯出以命名空間匯入（import * as bk）：修前版尚無 createBkLinux／typeTimeoutMs 時，各案以 TypeError 轉紅，
// 而不是整檔載入失敗而看不出哪些案紅。

import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import * as bk from '../src/backend/bkLinux.mjs'

const OK = { ok: true, stdout: '', stderr: '', code: 0, error: '', durationMs: 1, pid: 1, attempts: 1 }
// 失敗結果之形狀照 wsemi execCli 之實際回傳（真 execCli 各種失敗取一次核對）：必帶 failReason，errorCode 只在 failReason 為 'error'（未能啟動）時有。
// 種類由各案明給（kind 為 failReason，或 { failReason, errorCode }），不在替身內以 error 文字推導；kind 為 null 即無此二鍵（異形）
const FAIL = (kind, error, extra = {}) => ({ ok: false, stdout: '', stderr: '', code: 1, error, ...(typeof kind === 'string' ? { failReason: kind } : kind), durationMs: 1, pid: 1, attempts: 1, ...extra })
const NO_EXE = { failReason: 'error', errorCode: 'ENOENT' }
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4, 5])

// execCli 替身：記錄呼叫；plan(prog, args, opt) 回傳結果物件（可為 async）；預設成功
function makeExec(plan = () => OK) {
    const calls = []
    const execCli = async (prog, args, opt) => {
        calls.push({ prog, args: [...args], opt })
        return plan(prog, args, opt)
    }
    return { execCli, calls }
}

function make(plan, extra = {}) {
    const ex = makeExec(plan)
    const b = bk.createBkLinux({ execCli: ex.execCli, display: ':77', ...extra })
    return { b, calls: ex.calls }
}

const rejection = async (fn) => {
    try {
        await fn()
    }
    catch (err) {
        return err
    }
    assert.fail('預期 reject，但成功返回')
}

// 對外錯誤可見之全部字串：message、code 與所有自有屬性值（不含 stack，stack 只含 message 與程式路徑）
const visible = (err) => [err.message, err.code, ...Object.keys(err).map((k) => String(err[k]))].join('\n')


describe('bkLinux（以 execCli 替身）', () => {

    describe('呼叫形狀：成功路徑之引數、環境、逾時（既有行為不變）', () => {

        it('[SC-D2] 滑鼠：引數陣列（座標之前皆有 --，負座標不被當成選項），經 execCli(prog, args, { timeoutMs, env: { DISPLAY } })', async () => {
            const { b, calls } = make()
            await b.mouseClick(10, 20)
            await b.mouseClick(11, 21, 3)
            await b.mouseDblClick(12, 22)
            await b.mouseDrag(1, 2, 3, 4)
            await b.mouseDrag(1, 2, 3, 4, 2)
            await b.mouseScroll(5, 6, 'up', 2)
            await b.mouseScroll(5, 6, 'left')
            await b.mouseScroll(5, 6, 'nonsense')
            await b.mouseDrag(-1, -2, -3, -4)
            assert.deepEqual(calls.map((c) => [c.prog, c.args]), [
                ['xdotool', ['mousemove', '--', '10', '20', 'click', '1']],
                ['xdotool', ['mousemove', '--', '11', '21', 'click', '3']],
                ['xdotool', ['mousemove', '--', '12', '22', 'click', '--repeat', '2', '1']],
                ['xdotool', ['mousemove', '--', '1', '2', 'mousedown', '1', 'mousemove', '--sync', '--', '3', '4', 'mouseup', '1']],
                ['xdotool', ['mousemove', '--', '1', '2', 'mousedown', '2', 'mousemove', '--sync', '--', '3', '4', 'mouseup', '2']],
                ['xdotool', ['mousemove', '--', '5', '6', 'click', '--repeat', '2', '4']],
                ['xdotool', ['mousemove', '--', '5', '6', 'click', '--repeat', '3', '6']],
                ['xdotool', ['mousemove', '--', '5', '6', 'click', '--repeat', '3', '5']],
                ['xdotool', ['mousemove', '--', '-1', '-2', 'mousedown', '1', 'mousemove', '--sync', '--', '-3', '-4', 'mouseup', '1']],
            ])
            for (const c of calls) {
                assert.equal(c.opt.timeoutMs, 5000, '非 type 之呼叫為固定 5 秒')
                assert.equal(c.opt.env.DISPLAY, ':77', 'DISPLAY 經 execCli 之 env 傳入（併入 process.env）')
            }
        })

        it('[SC-D2] 鍵盤 key：引數為 key -- <鍵名>', async () => {
            const { b, calls } = make()
            await b.keyboardKey('ctrl+v')
            assert.deepEqual(calls.map((c) => [c.prog, c.args, c.opt.timeoutMs]), [['xdotool', ['key', '--', 'ctrl+v'], 5000]])
        })

        it('BKL-04 鍵盤 key：單一字元之標點與非 ASCII 改為 U<碼點>；字母、數字、具名鍵與修飾鍵原樣', async () => {
            const { b, calls } = make()
            for (const k of ['-', 'ctrl+-', 'ctrl+shift+=', 'alt+/', '[', '中', 'a', 'Z', '0', '9', 'ctrl+z', 'Return', 'ctrl+Page_Up', 'F5']) await b.keyboardKey(k)
            assert.deepEqual(calls.map((c) => c.args[2]), ['U2d', 'ctrl+U2d', 'ctrl+shift+U3d', 'alt+U2f', 'U5b', 'U4e2d', 'a', 'Z', '0', '9', 'ctrl+z', 'Return', 'ctrl+Page_Up', 'F5'])
        })

        it('BKL-04 鍵盤 type：CRLF 為一次 Enter，單獨之 CR、LF 各一次', async () => {
            const { b, calls } = make()
            for (const [s, n] of [['\r\n', 1], ['\r', 1], ['\n', 1], ['\n\r', 2], ['\r\r', 2], ['\n\n', 2], ['\r\r\n', 2], ['\r\n\r\n', 2], ['\r\n\n', 2]]) {
                calls.length = 0
                await b.keyboardType(s)
                assert.deepEqual(calls.map((c) => c.args), Array(n).fill(['key', 'Return']), JSON.stringify(s))
            }
        })

        it('[SC-D3] 鍵盤 type：ASCII 連續段走 type、控制字元與非 ASCII 走 key，依序切段', async () => {
            const { b, calls } = make()
            await b.keyboardType('ab\t中c\r\nd😀')
            assert.deepEqual(calls.map((c) => c.args), [
                ['type', '--clearmodifiers', '--', 'ab'],
                ['key', 'Tab'],
                ['key', 'U4e2d'],
                ['type', '--clearmodifiers', '--', 'c'],
                ['key', 'Return'],
                ['type', '--clearmodifiers', '--', 'd'],
                ['key', 'U1f600'],
            ])
        })

        it('[SC-D3] 鍵盤 type 之切段邊界：0x20（空白）與 0x7E（~）屬 type 段，0x1F 與 0x7F（DEL）走 key', async () => {
            const { b, calls } = make()
            await b.keyboardType('\x1f A~\x7f~ ')
            assert.deepEqual(calls.map((c) => c.args), [
                ['key', 'U1f'],
                ['type', '--clearmodifiers', '--', ' A~'],
                ['key', 'U7f'],
                ['type', '--clearmodifiers', '--', '~ '],
            ])
        })

        it('滑鼠捲動四個方向對應按鈕 up=4、down=5、left=6、right=7（既有行為；right 不得落入預設之 5）', async () => {
            const { b, calls } = make()
            for (const d of ['up', 'down', 'left', 'right']) await b.mouseScroll(1, 2, d, 1)
            assert.deepEqual(calls.map((c) => c.args.at(-1)), ['4', '5', '6', '7'])
        })

        it('預設 display 取 DISPLAY 環境變數，未設為 :99（與修前同）', async () => {
            const ex = makeExec()
            const b = bk.createBkLinux({ execCli: ex.execCli })
            await b.keyboardKey('a')
            assert.equal(ex.calls[0].opt.env.DISPLAY, process.env.DISPLAY || ':99')
        })

        it('預設匯出為可用之後端物件，具備後端契約之 8 個方法', () => {
            for (const k of ['screenshot', 'mouseClick', 'mouseDblClick', 'mouseDrag', 'mouseScroll', 'keyboardKey', 'keyboardType', 'getMemoryInfo']) {
                assert.equal(typeof bk.default[k], 'function', k)
            }
        })
    })


    describe('SC-D2：失敗只拋固定詞彙之錯誤（不含引數、打字內容、完整指令列）', () => {

        const SECRET = 'Zq7#hunter2-SECRET'

        // 各種子程序之失敗形狀（皆為 wsemi execCli 之實際 error 格式）；stderr、stdout 刻意回顯引數（真實工具常如此）
        const echo = (kind, error, extra = {}) => FAIL(kind, error, { stderr: `xdotool: error: ${SECRET}`, stdout: `typed ${SECRET}`, ...extra })

        const callers = [
            ['mouseClick', (b) => b.mouseClick(31337, 4242)],
            ['mouseDblClick', (b) => b.mouseDblClick(31337, 4242)],
            ['mouseDrag', (b) => b.mouseDrag(31337, 4242, 5151, 6262)],
            ['mouseScroll', (b) => b.mouseScroll(31337, 4242, 'down', 7)],
            ['keyboardKey', (b) => b.keyboardKey(`ctrl+${SECRET}`)],
            ['keyboardType', (b) => b.keyboardType(SECRET)],
            ['keyboardType（非 ASCII 段）', (b) => b.keyboardType(`中${SECRET}`)],
        ]

        for (const [name, call] of callers) {
            it(`[SC-D2] ${name}：非零離開碼 → 固定訊息 "xdotool failed"、code BACKEND_FAILED，無任何引數或輸出`, async () => {
                const { b } = make(() => echo('exit', 'Exit code 1'))
                const err = await rejection(() => call(b))
                assert.equal(err.message, 'xdotool failed')
                assert.equal(err.code, 'BACKEND_FAILED')
                for (const bad of [SECRET, 'hunter2', '31337', '4242', '5151', '6262', 'typed', 'error:']) {
                    assert.ok(!visible(err).includes(bad), `錯誤不得含「${bad}」`)
                }
            })
        }

        it('[SC-D2] 訊號結束（Signal: X）→ 固定訊息 xdotool failed', async () => {
            const { b } = make(() => echo('signal', 'Signal: SIGSEGV', { code: null }))
            const err = await rejection(() => b.keyboardType(SECRET))
            assert.equal(err.message, 'xdotool failed')
            assert.equal(err.code, 'BACKEND_FAILED')
        })

        it('[SC-D2] 執行檔不存在（ENOENT）→ 固定訊息 "xdotool unavailable"、code BACKEND_UNAVAILABLE，不帶 execCli 之原文', async () => {
            const { b } = make(() => FAIL(NO_EXE, 'ENOENT: spawn xdotool ENOENT', { code: null, pid: undefined }))
            const err = await rejection(() => b.keyboardKey('Return'))
            assert.equal(err.message, 'xdotool unavailable')
            assert.equal(err.code, 'BACKEND_UNAVAILABLE')
        })

        it('[SC-D2] 其他無法啟動之錯誤（EACCES 等）→ xdotool failed（不當成 unavailable）', async () => {
            const { b } = make(() => FAIL({ failReason: 'error', errorCode: 'EACCES' }, 'EACCES: permission denied', { code: null, pid: undefined }))
            const err = await rejection(() => b.keyboardKey('Return'))
            assert.equal(err.message, 'xdotool failed')
        })

        it('[SC-D2] execCli 回傳異形（undefined、null、無 error 欄位、ok 非 true）一律視為失敗，不當成功', async () => {
            for (const weird of [undefined, null, {}, { ok: 'true' }, { ok: 1 }, { ok: false }]) {
                const { b } = make(() => weird)
                const err = await rejection(() => b.keyboardKey('Return'))
                assert.equal(err.message, 'xdotool failed', JSON.stringify(weird))
                assert.equal(err.code, 'BACKEND_FAILED')
            }
        })

        it('[SC-D2] execCli 本身拋錯（替身以外之不預期情形）→ 同樣收斂為固定詞彙，不外洩其訊息', async () => {
            const { b } = make(() => {
                throw new Error(`boom ${SECRET}`)
            })
            const err = await rejection(() => b.keyboardType(SECRET))
            assert.equal(err.message, 'xdotool failed')
            assert.ok(!visible(err).includes(SECRET))
        })

        it('[SC-D2] 逾時由 execCli 之逾時結果（failReason 為 timeout、stuck）判定 → 固定訊息 "xdotool timeout"、code TIMEOUT', async () => {
            for (const [kind, error] of [['timeout', 'TIMEOUT after 5s'], ['timeout', 'TIMEOUT after 0.5s'], ['stuck', 'TIMEOUT after 5s(子進程未能結束)']]) {
                const { b } = make(() => FAIL(kind, error, { code: null }))
                const err = await rejection(() => b.keyboardKey('Return'))
                assert.equal(err.message, 'xdotool timeout', error)
                assert.equal(err.code, 'TIMEOUT', error)
            }
        })

        it('[SC-D2] 逾時之歸類不取決於打字內容或輸出文字：含 "timeout" 之文字＋一般失敗 → 不是 TIMEOUT', async () => {
            const { b } = make(() => FAIL('exit', 'Exit code 1', { stderr: 'timeout timed out Timeout', stdout: 'timeout' }))
            const err = await rejection(() => b.keyboardType('please timeout now, timed out?'))
            assert.equal(err.code, 'BACKEND_FAILED')
            assert.ok(!/timeout|timed?\s?out/i.test(err.message), `訊息不得含 timeout 字樣：${err.message}`)
        })

        it('[SC-D2] 反向：真逾時但引數與輸出皆無 timeout 字樣 → 仍為 TIMEOUT', async () => {
            const { b } = make(() => FAIL('timeout', 'TIMEOUT after 5s', { code: null }))
            const err = await rejection(() => b.mouseClick(1, 2))
            assert.equal(err.code, 'TIMEOUT')
        })

        it('[SC-D2] 多段 type 於第二段失敗：中止，不再呼叫後續段，錯誤仍為固定詞彙', async () => {
            let n = 0
            const { b, calls } = make(() => (++n === 2 ? echo('exit', 'Exit code 1') : OK))
            const err = await rejection(() => b.keyboardType(`a中${SECRET}`))
            assert.equal(err.message, 'xdotool failed')
            assert.equal(calls.length, 2, '第 2 次失敗即停止')
        })

        it('[LIMIT-01] 多段 type 於第一段執行期間到期（isLate 轉為 true）→ 不起其後各段；未到期或未給 isLate 者全部送出', async () => {
            for (const [lateAfter, nCall] of [[1, 1], [2, 2], [Infinity, 3]]) {
                let n = 0
                const { b, calls } = make(() => {
                    n += 1
                    return OK
                })
                await b.keyboardType('a中b', { isLate: () => n >= lateAfter })
                assert.equal(calls.length, nCall, `第 ${lateAfter} 段後到期`)
            }
            const { b, calls } = make()
            await b.keyboardType('a中b')
            assert.equal(calls.length, 3)
        })
    })


    // spec（BKL-01）：失敗種類一律讀 execCli 結果之 failReason、errorCode，不比對 error 文字。
    // 每案之 error 文字刻意與種類不符，使「依文字判定」之寫法必然轉紅
    describe('SC-n1：失敗種類只看 failReason 與 errorCode，不看 error 文字', () => {

        const classifyOf = async (r) => {
            const { b } = make(() => r)
            const err = await rejection(() => b.keyboardKey('Return'))
            return [err.code, err.message]
        }
        const TIMEOUT = ['TIMEOUT', 'xdotool timeout']
        const NO_PROG = ['BACKEND_UNAVAILABLE', 'xdotool unavailable']
        const FAILED = ['BACKEND_FAILED', 'xdotool failed']

        it('[SC-n1] ①failReason 為 timeout 而 error 文字不同 → TIMEOUT', async () => {
            assert.deepEqual(await classifyOf(FAIL('timeout', '逾時 5s', { code: null })), TIMEOUT)
        })

        it('[SC-n1] ②failReason 為 stuck 而 error 文字不同 → TIMEOUT', async () => {
            assert.deepEqual(await classifyOf(FAIL('stuck', '子進程未能結束', { code: null })), TIMEOUT)
        })

        it('[SC-n1] ③failReason 為 exit 而 error 以 "TIMEOUT after " 起首 → BACKEND_FAILED', async () => {
            assert.deepEqual(await classifyOf(FAIL('exit', 'TIMEOUT after 5s')), FAILED)
        })

        it('[SC-n1] ④failReason 為 error、errorCode 為 ENOENT 而 error 文字不同 → BACKEND_UNAVAILABLE', async () => {
            assert.deepEqual(await classifyOf(FAIL(NO_EXE, '找不到執行檔', { code: null })), NO_PROG)
        })

        it('[SC-n1] ⑤failReason 為 error、errorCode 為 EACCES 而 error 以 "ENOENT" 起首 → BACKEND_FAILED', async () => {
            assert.deepEqual(await classifyOf(FAIL({ failReason: 'error', errorCode: 'EACCES' }, 'ENOENT: x', { code: null })), FAILED)
        })

        // 判準表：failReason 9 種（含無此鍵）× errorCode（ENOENT、EACCES、無）；每格另以三種 error 文字各驗一次（吻合舊逾時起首、吻合舊 ENOENT 起首、皆不吻合），共 81 格
        const TABLE = [
            // failReason, errorCode=ENOENT, errorCode=EACCES, 無 errorCode
            ['error', NO_PROG, FAILED, FAILED],
            ['params', FAILED, FAILED, FAILED],
            ['timeout', TIMEOUT, TIMEOUT, TIMEOUT],
            ['stuck', TIMEOUT, TIMEOUT, TIMEOUT],
            ['exit', FAILED, FAILED, FAILED],
            ['signal', FAILED, FAILED, FAILED],
            ['validate', FAILED, FAILED, FAILED],
            ['truncated', FAILED, FAILED, FAILED],
            [null, FAILED, FAILED, FAILED], // 無 failReason：不退回文字判定
        ]
        const TEXTS = ['TIMEOUT after 5s', 'ENOENT: spawn xdotool ENOENT', 'other text']

        for (const [reason, ...wants] of TABLE) {
            it(`[SC-n1] 判準表：failReason ${reason === null ? '不存在' : `為 ${reason}`} × errorCode 3 種 × error 文字 3 種`, async () => {
                for (const [i, errorCode] of ['ENOENT', 'EACCES', null].entries()) {
                    for (const text of TEXTS) {
                        const kind = { ...(reason === null ? {} : { failReason: reason }), ...(errorCode === null ? {} : { errorCode }) }
                        assert.deepEqual(await classifyOf(FAIL(kind, text)), wants[i], `errorCode=${errorCode}、error=${text}`)
                    }
                }
            })
        }
    })


    describe('SC-D3：type 之逾時隨文字長度增加（有上限）', () => {

        it('[SC-D3] typeTimeoutMs：5000 ms ＋ 每字 30 ms，上限 300000 ms', () => {
            assert.equal(bk.typeTimeoutMs(0), 5000)
            assert.equal(bk.typeTimeoutMs(1), 5030)
            assert.equal(bk.typeTimeoutMs(100), 8000)
            assert.equal(bk.typeTimeoutMs(1000), 35000)
            assert.equal(bk.typeTimeoutMs(9833), 300 * 1000 - 10, '9833 字 → 299990，尚未達上限')
            assert.equal(bk.typeTimeoutMs(9834), 300000, '9834 字起達上限')
            assert.equal(bk.typeTimeoutMs(100000), 300000)
            assert.equal(bk.typeTimeoutMs(Number.MAX_SAFE_INTEGER), 300000)
        })

        it('[SC-D3] typeTimeoutMs：非有限非負數之長度視為 0（回基底 5000），不回 NaN', () => {
            for (const v of [NaN, -1, -Infinity, undefined, null, 'x', {}, 1.5 - 3]) {
                assert.equal(bk.typeTimeoutMs(v), 5000, String(v))
            }
            assert.equal(bk.typeTimeoutMs(Infinity), 300000, 'Infinity 取上限')
        })

        it('[SC-D3] 逾時於長度小於上限處嚴格遞增（鑑別「有隨長度縮放」）', () => {
            let prev = bk.typeTimeoutMs(0)
            for (const n of [1, 2, 10, 100, 1000, 9000]) {
                const t = bk.typeTimeoutMs(n)
                assert.ok(t > prev, `${n} 字之逾時 ${t} 須大於較短者 ${prev}`)
                prev = t
            }
        })

        it('[SC-D3] keyboardType 傳給 execCli 之 timeoutMs 即 typeTimeoutMs(該段字數)；長文字遠大於固定 5 秒', async () => {
            const { b, calls } = make()
            await b.keyboardType('x'.repeat(1000))
            await b.keyboardType('x'.repeat(20000))
            await b.keyboardType('hi')
            assert.deepEqual(calls.map((c) => c.opt.timeoutMs), [35000, 300000, 5060])
        })

        it('[SC-D3] 多段時各段依自己之字數計；key 段（Tab／Unicode）用固定 5000', async () => {
            const { b, calls } = make()
            await b.keyboardType(`${'a'.repeat(300)}\t中${'b'.repeat(10)}`)
            assert.deepEqual(calls.map((c) => [c.args[0], c.opt.timeoutMs]), [
                ['type', 5000 + 30 * 300],
                ['key', 5000],
                ['key', 5000],
                ['type', 5000 + 30 * 10],
            ])
        })

        it('[SC-D3] 字數以 JS 字元（UTF-16 單位）計；type 段只含 ASCII，與字元數相同', async () => {
            const { b, calls } = make()
            await b.keyboardType('abc')
            assert.equal(calls[0].opt.timeoutMs, bk.typeTimeoutMs(3))
        })
    })


    describe('SC-D5：截圖暫存檔', () => {

        // execCli 替身：模擬 import 把 PNG 寫到最後一個引數
        const writer = (prog, args) => {
            fs.writeFileSync(args[args.length - 1], PNG)
            return OK
        }

        it('[SC-D5] 暫存檔在 os.tmpdir() 之下、檔名 sc_ 前綴 .png、不使用固定共用資料夾；成功後已刪除', async () => {
            const { b, calls } = make(writer)
            const img = await b.screenshot(null)
            assert.equal(img, PNG.toString('base64'), '回傳為檔案內容之 base64')
            const [c] = calls
            assert.equal(c.prog, 'import')
            assert.deepEqual(c.args.slice(0, 2), ['-window', 'root'])
            const file = c.args[c.args.length - 1]
            assert.equal(path.dirname(path.resolve(file)), path.resolve(os.tmpdir()), '直接位於 os.tmpdir() 下，不另開共用資料夾')
            assert.match(path.basename(file), /^sc_[A-Za-z0-9._-]+\.png$/)
            assert.ok(!file.replaceAll('\\', '/').includes('/screenshots/'), '不得再用固定 /tmp/screenshots')
            assert.equal(fs.existsSync(file), false, '成功後暫存檔已刪除')
            assert.equal(c.opt.timeoutMs, 5000)
            assert.equal(c.opt.env.DISPLAY, ':77')
        })

        it('[SC-D5] 區域截圖：引數含 -crop <寬>x<高>+<x>+<y>，其後為暫存檔', async () => {
            const { b, calls } = make(writer)
            await b.screenshot({ x: 3, y: 4, width: 50, height: 60 })
            assert.deepEqual(calls[0].args.slice(0, 4), ['-window', 'root', '-crop', '50x60+3+4'])
            assert.equal(calls[0].args.length, 5)
        })

        it('[SC-D5] 每次截圖之暫存檔名各不相同（並行請求不互蓋）', async () => {
            const { b, calls } = make(writer)
            await Promise.all([b.screenshot(null), b.screenshot(null), b.screenshot(null)])
            const names = calls.map((c) => c.args[c.args.length - 1])
            assert.equal(new Set(names).size, 3, names.join(' | '))
        })

        it('[SC-D5] 失敗路徑：execCli 失敗（即使已寫出部分檔案）→ 固定詞彙錯誤，暫存檔仍被刪除（清理路徑不變）', async () => {
            let file = null
            const { b } = make((prog, args) => {
                file = args[args.length - 1]
                fs.writeFileSync(file, PNG)
                return FAIL('exit', 'Exit code 1', { stderr: `import: unable to open X server ${file}` })
            })
            const err = await rejection(() => b.screenshot(null))
            assert.equal(err.message, 'import failed')
            assert.equal(err.code, 'BACKEND_FAILED')
            assert.ok(!visible(err).includes(path.basename(file)), '錯誤不含暫存檔路徑')
            assert.equal(fs.existsSync(file), false, '失敗後暫存檔已刪除')
        })

        it('[SC-D5] 逾時：import 逾時 → TIMEOUT / "import timeout"，暫存檔已刪除', async () => {
            let file = null
            const { b } = make((prog, args) => {
                file = args[args.length - 1]
                fs.writeFileSync(file, PNG)
                return FAIL('timeout', 'TIMEOUT after 5s', { code: null })
            })
            const err = await rejection(() => b.screenshot(null))
            assert.equal(err.message, 'import timeout')
            assert.equal(err.code, 'TIMEOUT')
            assert.equal(fs.existsSync(file), false)
        })

        it('[SC-D5] execCli 成功但沒寫出檔案：失敗（讀檔錯誤收斂為固定詞彙，不含路徑），不留檔', async () => {
            let file = null
            const { b } = make((prog, args) => {
                file = args[args.length - 1]
                return OK
            })
            const err = await rejection(() => b.screenshot(null))
            assert.equal(err.message, 'import failed')
            assert.ok(!visible(err).includes(path.basename(file)))
            assert.equal(fs.existsSync(file), false)
        })
    })


    describe('getMemoryInfo', () => {

        const FREE = [
            '              total        used        free      shared  buff/cache   available',
            'Mem:    16000000000  8000000000  1000000000   100000000  7000000000  7500000000',
            'Swap:    2000000000           0  2000000000',
            '',
        ].join('\n')

        it('解析 free -b 之 total、used、available，並附 chromeRSS（經 getChromeRss 注入）', async () => {
            const { b, calls } = make(() => ({ ...OK, stdout: FREE }), { getChromeRss: async () => 123456 })
            const m = await b.getMemoryInfo()
            assert.deepEqual(m, { total: 16000000000, used: 8000000000, available: 7500000000, chromeRSS: 123456 })
            assert.deepEqual([calls[0].prog, calls[0].args, calls[0].opt.timeoutMs], ['free', ['-b'], 5000])
        })

        it('free 失敗（任何形狀）或輸出無法解析 → null，不拋錯（修前同）', async () => {
            for (const r of [FAIL('exit', 'Exit code 1'), FAIL(NO_EXE, 'ENOENT: x', { code: null }), FAIL('timeout', 'TIMEOUT after 5s'), { ...OK, stdout: '' }, { ...OK, stdout: 'garbage' }, undefined]) {
                const { b } = make(() => r, { getChromeRss: async () => 1 })
                assert.equal(await b.getMemoryInfo(), null)
            }
        })
    })
})
