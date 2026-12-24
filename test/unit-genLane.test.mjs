// unit：src/util/genLane.mjs（名額）、src/util/runLimited.mjs（計時與補做放開）、src/util/opLimits.mjs（各操作之時限）
//
// spec：帳本 LANE-01（名額）、LIMIT-01（時限）。時間為規格者以 node:test 之 mock.timers 驅動，不實等；經真 HTTP 之行為見 api-lanes。
// 期望之毫秒數皆為本檔寫死之常數，不取自 src。

import assert from 'node:assert/strict'
import { mock } from 'node:test'
import genLane from '../src/util/genLane.mjs'
import runLimited from '../src/util/runLimited.mjs'
import opLimits from '../src/util/opLimits.mjs'
import { deferred } from './tools/respTap.mjs'

const flush = async () => {
    for (let i = 0; i < 5; i++) await new Promise((resolve) => setImmediate(resolve))
}

// 請求之替身：leave() 為請求端離開
function genReq({ isActive = true } = {}) {
    const listeners = []
    return {
        active: () => isActive,
        raw: { res: { once: (ev, fn) => listeners.push([ev, fn]) } },
        leave: () => listeners.filter(([ev]) => ev === 'close').forEach(([, fn]) => fn()),
    }
}

// 送出一個工作：記下開始之次序，由 end() 結束
function genJobs(lane) {
    const started = []
    const send = (id, request = genReq()) => {
        const d = deferred()
        const job = { id, request, end: d.resolve, out: undefined }
        job.done = lane.run(request, async () => {
            started.push(id)
            const v = await d.promise
            if (v instanceof Error) throw v
            return v
        }).then((v) => {
            job.out = v
        }, (err) => {
            job.out = err.code || err.message
        })
        return job
    }
    return { started, send }
}

describe('unit-genLane', () => {

    beforeEach(() => mock.timers.enable({ apis: ['setTimeout'] }))
    afterEach(() => mock.timers.reset())

    describe('genLane：名額', () => {
        const CFG = { maxConcurrent: 1, maxQueue: 2, queueTimeoutMs: 1000 }

        it('同時執行數已滿者等候，讓出後依到達順序執行；回傳各自之結果', async () => {
            const { started, send } = genJobs(genLane({ ...CFG, maxConcurrent: 2, maxQueue: 5 }))
            const jobs = [1, 2, 3, 4, 5].map((id) => send(id))
            await flush()
            assert.deepEqual(started, [1, 2])
            jobs[1].end('b')
            await flush()
            assert.deepEqual(started, [1, 2, 3])
            jobs[0].end('a')
            jobs[2].end('c')
            await flush()
            assert.deepEqual(started, [1, 2, 3, 4, 5])
            jobs[3].end('d')
            jobs[4].end('e')
            await Promise.all(jobs.map((x) => x.done))
            assert.deepEqual(jobs.map((x) => x.out), ['a', 'b', 'c', 'd', 'e'])
        })

        it('失敗與同步拋錯者亦讓出名額，錯誤原樣傳回', async () => {
            const lane = genLane({ ...CFG, maxQueue: 0 })
            const boom = new Error('boom')
            await assert.rejects(lane.run(genReq(), async () => {
                throw boom
            }), (e) => e === boom)
            await assert.rejects(lane.run(genReq(), () => {
                throw boom
            }), (e) => e === boom)
            assert.equal(await lane.run(genReq(), async () => 'next'), 'next')
        })

        it('等候數已滿 → 立即 E_LANE_BUSY，不執行；已在等候者不受影響', async () => {
            const { started, send } = genJobs(genLane(CFG))
            const [a, b, c, d] = [1, 2, 3, 4].map((id) => send(id))
            await flush()
            assert.deepEqual([a.out, b.out, c.out, d.out], [undefined, undefined, undefined, 'E_LANE_BUSY'])
            for (const x of [a, b, c]) x.end('ok')
            await flush()
            assert.deepEqual([started, b.out, c.out], [[1, 2, 3], 'ok', 'ok'])
        })

        it('maxQueue 為 0：有名額即執行，沒有即 E_LANE_BUSY', async () => {
            const { started, send } = genJobs(genLane({ ...CFG, maxQueue: 0 }))
            const a = send(1)
            const b = send(2)
            await flush()
            assert.deepEqual([started, b.out], [[1], 'E_LANE_BUSY'])
            a.end('ok')
            await a.done
            send(3)
            await flush()
            assert.deepEqual(started, [1, 3])
        })

        it('等候恰滿時限 → E_LANE_TIMEOUT，讓出等候位置且不執行；差 1 毫秒者仍在等候', async () => {
            const { started, send } = genJobs(genLane({ ...CFG, maxQueue: 1 }))
            const a = send(1)
            const b = send(2)
            await flush()
            mock.timers.tick(999)
            await flush()
            assert.equal(b.out, undefined)
            mock.timers.tick(1)
            await flush()
            assert.equal(b.out, 'E_LANE_TIMEOUT')
            const c = send(3) // 等候位置已讓出
            await flush()
            assert.equal(c.out, undefined)
            a.end('ok')
            await flush()
            assert.deepEqual(started, [1, 3])
        })

        it('輪到執行者之執行時間不受等候時限影響', async () => {
            const { started, send } = genJobs(genLane(CFG))
            const a = send(1)
            const b = send(2)
            const c = send(3)
            await flush()
            c.request.leave()
            a.end('ok')
            await flush()
            assert.deepEqual([started, c.out], [[1, 2], 'E_LANE_LEFT'])
            mock.timers.tick(5000)
            await flush()
            assert.equal(b.out, undefined)
            b.end('late')
            await b.done
            assert.equal(b.out, 'late')
        })

        it('離開、輪到執行、停止者皆清除等候計時，不留下計時器拖住行程結束', async () => {
            mock.timers.reset() // 量真實之計時器
            const nTimer = () => process.getActiveResourcesInfo().filter((x) => x === 'Timeout').length
            const lane = genLane({ ...CFG, maxQueue: 3, queueTimeoutMs: 60000 })
            const { started, send } = genJobs(lane)
            const a = send(1)
            await flush()
            const base = nTimer()
            const [b, c] = [2, 3, 4].map((id) => send(id))
            assert.equal(nTimer(), base + 3)
            b.request.leave()
            assert.equal(nTimer(), base + 2)
            a.end('ok')
            await flush()
            assert.deepEqual([started, nTimer()], [[1, 3], base + 1])
            lane.stop()
            assert.equal(nTimer(), base)
            c.end('ok')
            await c.done
        })

        it('等候中請求端離開 → E_LANE_LEFT、立即讓出等候位置、不執行；執行中離開者照常做完', async () => {
            const { started, send } = genJobs(genLane({ ...CFG, maxQueue: 1 }))
            const a = send(1)
            const b = send(2)
            await flush()
            b.request.leave()
            await flush()
            assert.equal(b.out, 'E_LANE_LEFT')
            const c = send(3)
            a.request.leave()
            await flush()
            assert.deepEqual([a.out, c.out], [undefined, undefined])
            a.end('ok')
            await flush()
            assert.deepEqual([started, a.out], [[1, 3], 'ok'])
        })

        it('送入當下請求端已離開 → E_LANE_LEFT，有名額亦不執行', async () => {
            const { started, send } = genJobs(genLane(CFG))
            const a = send(1, genReq({ isActive: false }))
            await a.done
            assert.deepEqual([started, a.out], [[], 'E_LANE_LEFT'])
        })

        it('stop：等候者與其後之請求皆 E_LANE_STOP 且不執行，執行中者照常完成；open 後恢復', async () => {
            const lane = genLane(CFG)
            const { started, send } = genJobs(lane)
            const [a, b, c] = [1, 2, 3].map((id) => send(id))
            await flush()
            lane.stop()
            const d = send(4)
            await flush()
            assert.deepEqual([a.out, b.out, c.out, d.out], [undefined, 'E_LANE_STOP', 'E_LANE_STOP', 'E_LANE_STOP'])
            a.end('ok')
            await a.done
            assert.deepEqual([started, a.out], [[1], 'ok'])
            lane.open()
            send(5)
            await flush()
            assert.deepEqual(started, [1, 5])
        })

        it('stop 兩次與一次相同：等候者只拒絕一次，執行中者照常完成並讓出名額；open 後仍一次只執行一個', async () => {
            const lane = genLane(CFG)
            const { started, send } = genJobs(lane)
            const [a, b] = [1, 2].map((id) => send(id))
            await flush()
            lane.stop()
            await flush()
            assert.equal(b.out, 'E_LANE_STOP')
            assert.doesNotThrow(() => lane.stop())
            const c = send(3)
            await flush()
            assert.deepEqual([a.out, b.out, c.out], [undefined, 'E_LANE_STOP', 'E_LANE_STOP'])
            a.end('ok')
            await a.done
            assert.deepEqual([started, a.out], [[1], 'ok'])
            lane.open()
            const [d, e] = [4, 5].map((id) => send(id))
            await flush()
            assert.deepEqual(started, [1, 4])
            d.end('ok')
            await flush()
            assert.deepEqual([started, d.out], [[1, 4, 5], 'ok'])
            e.end('ok')
            await e.done
        })

        it('錯誤之文字與代碼', async () => {
            const lane = genLane({ ...CFG, maxQueue: 0 })
            const hold = deferred()
            const running = lane.run(genReq(), () => hold.promise)
            const get = (request) => lane.run(request, async () => 1).then(() => null, (e) => [e instanceof Error, e.code, e.message])
            assert.deepEqual(await get(genReq()), [true, 'E_LANE_BUSY', 'too many operations are waiting'])
            assert.deepEqual(await get(genReq({ isActive: false })), [true, 'E_LANE_LEFT', 'the caller left before the operation started'])
            lane.stop()
            assert.deepEqual(await get(genReq()), [true, 'E_LANE_STOP', 'the server is stopping'])
            hold.resolve()
            await running
        })
    })

    describe('runLimited：計時與補做放開', () => {
        const CFG = { ms: 1000, label: 'x/y', msRelease: 200 }
        const track = (p) => {
            const t = { out: undefined }
            p.then((v) => {
                t.out = ['ok', v]
            }, (e) => {
                t.out = ['err', e.code, e.message]
            })
            return t
        }

        it('成功：回傳結果，不補做', async () => {
            let n = 0
            const r = await runLimited(async (step) => {
                step.setRelease(() => {
                    n += 1
                })
                return 'v'
            }, CFG)
            assert.deepEqual([r, n], ['v', 0])
        })

        it('到期：isLate 轉為 true、當下即補做，補做結束後才拋出 TIMEOUT；差 1 毫秒者未到期', async () => {
            const up = deferred()
            let step
            let n = 0
            const t = track(runLimited((s) => {
                step = s
                s.setRelease(() => {
                    n += 1
                    return up.promise
                })
                return new Promise(() => {})
            }, CFG))
            await flush()
            mock.timers.tick(999)
            await flush()
            assert.deepEqual([step.isLate(), n, t.out], [false, 0, undefined])
            mock.timers.tick(1)
            await flush()
            assert.deepEqual([step.isLate(), n, t.out], [true, 1, undefined])
            up.resolve()
            await flush()
            assert.deepEqual([n, t.out], [1, ['err', 'TIMEOUT', 'x/y timeout[1000ms]']])
        })

        it('補做永不結束：滿 msRelease 即拋出原本之失敗', async () => {
            const boom = Object.assign(new Error('boom'), { code: 'E_X' })
            const t = track(runLimited(async (s) => {
                s.setRelease(() => new Promise(() => {}))
                throw boom
            }, CFG))
            await flush()
            mock.timers.tick(199)
            await flush()
            assert.equal(t.out, undefined)
            mock.timers.tick(1)
            await flush()
            assert.deepEqual(t.out, ['err', 'E_X', 'boom'])
        })

        it('補做自己失敗（非同步、同步拋錯）→ 仍拋出原本之失敗；取消登記者不補做；失敗後 isLate 為 true', async () => {
            const boom = Object.assign(new Error('boom'), { code: 'E_X' })
            let step
            for (const release of [async () => {
                throw new Error('up failed')
            }, () => {
                throw new Error('up failed')
            }]) {
                await assert.rejects(runLimited(async (s) => {
                    step = s
                    s.setRelease(release)
                    throw boom
                }, CFG), (e) => e === boom)
                assert.equal(step.isLate(), true)
            }
            let n = 0
            await assert.rejects(runLimited(async (s) => {
                s.setRelease(() => {
                    n += 1
                })
                s.setRelease(null)
                throw boom
            }, CFG), (e) => e === boom)
            assert.equal(n, 0)
        })

        it('補做收到之 isOver()：補做期間為 false，補做滿時限或結束後為 true（多步之補做據以停止）', async () => {
            const boom = new Error('boom')
            for (const [label, isEnded] of [['滿時限', false], ['結束', true]]) {
                const up = deferred()
                let isOver
                const t = track(runLimited(async (s) => {
                    s.setRelease((f) => {
                        isOver = f
                        return up.promise
                    })
                    throw boom
                }, CFG))
                await flush()
                assert.deepEqual([isOver(), t.out], [false, undefined], label)
                if (isEnded) up.resolve()
                else mock.timers.tick(200)
                await flush()
                assert.deepEqual([isOver(), t.out], [true, ['err', undefined, 'boom']], label)
            }
        })

        it('同步拋錯之操作亦為拒絕（不逸出）', async () => {
            const boom = new Error('boom')
            await assert.rejects(runLimited(() => {
                throw boom
            }, CFG), (e) => e === boom)
        })
    })

    describe('T6 opLimits：各操作之時限', () => {
        const T = (n) => ({ text: 'x'.repeat(n) })

        it('固定時限之 16 條', () => {
            const want = {
                'chrome/open': 120000,
                'chrome/delete': 120000,
                'chrome/navigate': 20000,
                'chrome/screenshot': 10000,
                'chrome/evaluate': 10000,
                'chrome/mouse/click': 10000,
                'chrome/mouse/dblclick': 10000,
                'chrome/mouse/drag': 10000,
                'chrome/mouse/scroll': 10000,
                'chrome/keyboard/key': 10000,
                'screenshot': 30000,
                'mouse/click': 30000,
                'mouse/dblclick': 30000,
                'mouse/drag': 30000,
                'mouse/scroll': 30000,
                'keyboard/key': 30000,
            }
            const got = Object.fromEntries(Object.entries(opLimits.of).filter(([k]) => !k.endsWith('keyboard/type')).map(([k, f]) => [k, f({})]))
            assert.deepEqual(got, want)
        })

        it('輸入文字：依字數放寬，上限 300000（字數 0、1、上限前後）', () => {
            const page = opLimits.of['chrome/keyboard/type']
            assert.deepEqual([0, 1, 9666, 9667, 100000].map((n) => page(T(n))), [10000, 10030, 299980, 300000, 300000])
            const system = opLimits.of['keyboard/type']
            assert.deepEqual([0, 1, 2699, 2700, 2701, 100000].map((n) => system(T(n))), [30000, 30100, 299900, 300000, 300000, 300000])
        })

        it('補做放開之時限為 2000；表不可改寫', () => {
            assert.equal(opLimits.release, 2000)
            assert.ok(Object.isFrozen(opLimits) && Object.isFrozen(opLimits.of))
        })
    })

})
