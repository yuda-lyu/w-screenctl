// unit：src/util/exitAll.mjs（帳本 SIG-01：停止訊號之監聽與行程之結束集中一處）
//
// process.exit 以替身取代（只記錄離開碼）；時限以 mock.timers 推進。訊號以直接呼叫新增之監聽函數代替，不送真的訊號，不觸發測試框架自己之監聽。

import assert from 'node:assert/strict'
import { mock } from 'node:test'
import exitAll, { listenExit, unlistenExit } from '../src/util/exitAll.mjs'

const SIGNALS = ['SIGTERM', 'SIGINT']
const HARD = '[shutdown] hard timeout 60s, force exit'

const flush = async () => {
    for (let i = 0; i < 5; i++) await new Promise((resolve) => setImmediate(resolve))
}

describe('unit-exitAll：全部實例收尾後才結束行程', () => {

    let orig = null
    let base = null
    let codes = []
    let lines = []
    let all = [] // 本案所建之實例，收尾時一律放行並移除

    // 一個實例：收尾函數被呼叫後停在閘門，直到 open()
    const genOne = () => {
        const one = { calls: 0 }
        const p = new Promise((resolve) => {
            one.open = resolve
        })
        one.finish = () => {
            one.calls += 1
            return p
        }
        all.push(one)
        return one
    }
    const added = (sig) => process.listeners(sig).filter((f) => !base[sig].includes(f))
    const counts = () => SIGNALS.map((s) => added(s).length)

    beforeEach(() => {
        base = Object.fromEntries(SIGNALS.map((s) => [s, process.listeners(s)]))
        codes = []
        lines = []
        all = []
        orig = { exit: process.exit, log: console.log, error: console.error }
        process.exit = (code) => codes.push(code)
        console.log = console.error = (s) => lines.push(s)
        mock.timers.enable({ apis: ['setTimeout'] })
    })
    afterEach(async () => {
        for (const one of all) {
            one.open()
            unlistenExit(one.finish)
        }
        await flush()
        mock.timers.reset()
        process.exit = orig.exit
        console.log = orig.log
        console.error = orig.error
    })

    it('SIG-01 監聽：第一個實例開始執行時各訊號掛一個，其後之實例與重複登記不增加；最後一個停止後移除，可再掛上', () => {
        const [a, b] = [genOne(), genOne()]
        listenExit(a.finish)
        assert.deepEqual(counts(), [1, 1])
        listenExit(a.finish)
        listenExit(b.finish)
        assert.deepEqual(counts(), [1, 1])
        unlistenExit(a.finish)
        assert.deepEqual(counts(), [1, 1], '仍有一個在執行')
        unlistenExit(b.finish)
        assert.deepEqual(counts(), [0, 0])
        unlistenExit(b.finish)
        listenExit(b.finish)
        assert.deepEqual(counts(), [1, 1])
    })

    for (const sig of SIGNALS) {
        it(`SIG-01 ${sig} → 當下即開始全部實例之收尾；最後一個完成後才以 0 結束一次`, async () => {
            const [a, b, c] = [genOne(), genOne(), genOne()]
            for (const one of [a, b, c]) listenExit(one.finish)
            unlistenExit(c.finish)
            added(sig)[0](sig)
            assert.deepEqual([a.calls, b.calls, c.calls], [1, 1, 0], '已停止者不在內')
            assert.deepEqual(lines, [`[${sig}] shutting down...`])
            a.open()
            await flush()
            assert.deepEqual(codes, [], '另一個尚未完成')
            b.open()
            await flush()
            assert.deepEqual(codes, [0])
            mock.timers.tick(60000)
            await flush()
            assert.deepEqual([codes, lines.length], [[0], 1], '完成後不留時限')
        })
    }

    it('SIG-01 收尾中再收到訊號或再次呼叫 → 不重複收尾；同一訊號之監聽已移除（再送一次即由系統直接結束）', async () => {
        const a = genOne()
        listenExit(a.finish)
        // 以 emit 之等效方式執行 once 之監聽：rawListeners 之包裝會先移除自己
        const raw = process.rawListeners('SIGINT').find((f) => !base.SIGINT.includes(f.listener ?? f))
        raw.call(process, 'SIGINT')
        assert.deepEqual(counts(), [1, 0])
        added('SIGTERM')[0]('SIGTERM')
        await exitAll('manual', a.finish)
        assert.deepEqual([a.calls, codes, lines], [1, [], ['[SIGINT] shutting down...']])
        a.open()
        await flush()
        assert.deepEqual(codes, [0])
    })

    it('SIG-01 由其中一個實例要求結束 → 全部執行中者一併收尾；要求者已停止時亦收尾，且不重複', async () => {
        const [a, b] = [genOne(), genOne()]
        listenExit(a.finish)
        const p = exitAll('manual', a.finish)
        assert.equal(a.calls, 1)
        a.open()
        await p
        assert.deepEqual([codes, lines], [[0], ['[manual] shutting down...']])
        const p2 = exitAll('manual', b.finish)
        assert.deepEqual([a.calls, b.calls], [2, 1], 'b 未登記（已停止），仍收尾')
        b.open()
        await p2
        assert.deepEqual(codes, [0, 0])
    })

    it('SIG-01 收尾期間陸續登記 3 個 → 各收尾一次，全部完成後才以 0 結束', async () => {
        const [a, b, c, d] = [genOne(), genOne(), genOne(), genOne()]
        const calls = () => [a, b, c, d].map((one) => one.calls)
        listenExit(a.finish)
        const p = exitAll('manual', a.finish)
        listenExit(b.finish)
        a.open()
        await flush()
        assert.deepEqual([calls(), codes], [[1, 1, 0, 0], []], '收尾期間登記者接著收尾')
        unlistenExit(b.finish) // 收尾完成即移除登記（伺服器停止時）
        for (const one of [c, d]) listenExit(one.finish)
        b.open()
        await flush()
        assert.deepEqual([calls(), codes], [[1, 1, 1, 1], []], '同一輪內登記之兩個一併開始')
        c.open()
        await flush()
        assert.deepEqual(codes, [], '另一個尚未完成')
        d.open()
        await p
        assert.deepEqual([calls(), codes, lines], [[1, 1, 1, 1], [0], ['[manual] shutting down...']])
    })

    it('SIG-01 收尾期間登記者亦各有 60 秒，自其開始收尾起算；逾時者以 1 結束，先前逾時者不因其後者完成而改為 0', async () => {
        const [a, b] = [genOne(), genOne()]
        listenExit(a.finish)
        exitAll('manual', a.finish)
        listenExit(b.finish)
        mock.timers.tick(60000)
        await flush()
        assert.deepEqual([b.calls, codes, lines.slice(1)], [1, [], [HARD]], '前一個逾時後才開始')
        mock.timers.tick(59999)
        await flush()
        assert.deepEqual(codes, [])
        b.open()
        await flush()
        assert.deepEqual([codes, lines.slice(1)], [[1], [HARD]])

        const [c, d] = [genOne(), genOne()]
        for (const one of [a, b]) unlistenExit(one.finish)
        listenExit(c.finish)
        exitAll('manual', c.finish)
        listenExit(d.finish)
        c.open()
        await flush()
        mock.timers.tick(60000)
        await flush()
        assert.deepEqual([codes, lines.slice(3)], [[1, 1], [HARD]])
    })

    it('SIG-01 每次收尾完成又另有新實例登記 → 仍會結束，離開碼為 1', async () => {
        let calls = 0
        const add = () => {
            const one = genOne()
            const { finish } = one
            one.finish = () => {
                calls += 1
                if (calls >= 200) throw new Error('test: endless') // 案本身之上限
                add()
                one.open()
                return finish()
            }
            listenExit(one.finish)
            return one
        }
        await exitAll('manual', add().finish)
        assert.deepEqual([calls, codes], [20, [1]])
    })

    it('SIG-01 其中一個逾 60 秒仍未完成 → 其餘照常完成，之後以 1 結束並印一行', async () => {
        const [a, b] = [genOne(), genOne()]
        for (const one of [a, b]) listenExit(one.finish)
        exitAll('manual', a.finish)
        a.open()
        await flush()
        mock.timers.tick(59999)
        await flush()
        assert.deepEqual([codes, lines.length], [[], 1])
        mock.timers.tick(1)
        await flush()
        assert.deepEqual([codes, lines.slice(1)], [[1], [HARD]])
    })
})
