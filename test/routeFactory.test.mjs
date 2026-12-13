import assert from 'node:assert/strict'
import { errResponse, systemRoute, chromeRoute, lifecycleRoute } from '../src/routeFactory.mjs'

// 攔截 console.error（路由包裝在失敗時以 console.error 記一行 [<name>] failed: <訊息>）
async function captureErr(fn) {
    const orig = console.error
    const lines = []
    console.error = (...a) => lines.push(a.map(String).join(' '))
    try {
        const r = await fn()
        return { r, out: lines.join('\n') }
    }
    finally {
        console.error = orig
    }
}

const REQ = { payload: {} }
const chromeStub = (open, rejectWith) => ({
    isOpen: () => open,
    withPage: async () => {
        throw rejectWith
    },
})

describe('errResponse', () => {

    it('chromeState=closed → retry: after_recovery', () => {
        const err = new Error('chrome closed')
        err.chromeState = 'closed'
        assert.equal(errResponse(err).retry, 'after_recovery')
    })

    it('chromeState=dead → retry: after_recovery', () => {
        const err = new Error('chrome dead')
        err.chromeState = 'dead'
        assert.equal(errResponse(err).retry, 'after_recovery')
    })

    it('timeout message → retry: after_1s', () => {
        const err = new Error('xdotool timeout')
        assert.equal(errResponse(err).retry, 'after_1s')
    })

    it('unknown error → retry: never', () => {
        const err = new Error('xdotool not found in PATH')
        assert.equal(errResponse(err).retry, 'never')
    })

    it('non-Error coerces safely', () => {
        const r = errResponse('plain string')
        assert.equal(r.ok, false)
        assert.equal(r.error, 'plain string')
        assert.equal(r.retry, 'never')
        assert.equal(r.code, 'UNKNOWN')
    })

    it('shape is { ok, error, code, retry }', () => {
        const r = errResponse(new Error('foo'))
        assert.deepEqual(Object.keys(r).sort(), ['code', 'error', 'ok', 'retry'])
    })

    it('Playwright Target closed → after_recovery + CHROME_NOT_OPEN', () => {
        const err = new Error('Target page, context or browser has been closed')
        const r = errResponse(err)
        assert.equal(r.retry, 'after_recovery')
        assert.equal(r.code, 'CHROME_NOT_OPEN')
    })

    it('未匹配的環境錯誤 → never / UNKNOWN', () => {
        const err = new Error('spawn xdotool ENOENT')
        const r = errResponse(err)
        assert.equal(r.retry, 'never')
        assert.equal(r.code, 'UNKNOWN')
    })

    // SC-D4／SC-4（訊息取得改用 wsemi getErrorMessage）：任何型別之 reject 值皆得到可讀訊息，且取訊息本身不拋錯
    describe('SC-D4 訊息取得（getErrorMessage）', () => {

        it('字串 reject → error 為原文（不是 undefined）', () => {
            assert.equal(errResponse('disk full').error, 'disk full')
        })

        it('數字、物件 reject → 可讀文字；{ message } 物件取其 message', () => {
            assert.equal(errResponse(404).error, '404')
            assert.equal(errResponse({ message: 'obj msg' }).error, 'obj msg')
            assert.equal(errResponse({ a: 1 }).error, '{"a":1}')
        })

        it('cause 不外洩進對外訊息（只取 message；避免串入內部細節）', () => {
            const e = new Error('top', { cause: new Error('inner secret') })
            assert.equal(errResponse(e).error, 'top')
        })

        it('無訊息可取（null、undefined、new Error()）→ 固定之 unknown error，不給空字串', () => {
            for (const v of [null, undefined, new Error(''), '']) {
                const r = errResponse(v)
                assert.equal(r.error, 'unknown error', String(v))
                assert.equal(r.code, 'UNKNOWN')
            }
        })

        it('message 取值會拋錯之物件（getter 拋錯）→ 不拋錯、照常回 { ok: false }', () => {
            const evil = {}
            Object.defineProperty(evil, 'message', {
                get() {
                    throw new Error('getter boom')
                }
            })
            const r = errResponse(evil)
            assert.equal(r.ok, false)
            assert.equal(typeof r.error, 'string')
            assert.equal(r.code, 'UNKNOWN')
        })

        it('已撤銷之 Proxy 作為 reject 值 → 不拋錯', () => {
            const { proxy, revoke } = Proxy.revocable({}, {})
            revoke()
            const r = errResponse(proxy)
            assert.equal(r.ok, false)
            assert.equal(typeof r.error, 'string')
        })

        it('timeout 字樣之字串訊息仍分類為 TIMEOUT（既有行為不變）', () => {
            assert.equal(errResponse('socket timed out').code, 'TIMEOUT')
        })
    })

    // SC-D4：三個路由包裝在失敗時之 console 紀錄，字串 reject 修前記為 "failed: undefined"
    describe('SC-D4 路由包裝之 console 失敗紀錄', () => {

        const wrappers = [
            ['systemRoute', (rej) => systemRoute('sys/x', async () => {
                throw rej
            })],
            ['lifecycleRoute', (rej) => lifecycleRoute('life/x', async () => {
                throw rej
            })],
            ['chromeRoute（Chrome 開啟中）', (rej) => chromeRoute('chr/x', chromeStub(true, rej), async () => 1)],
        ]

        for (const [name, make] of wrappers) {
            it(`${name}：字串 reject → console 記原文，回應 error 為原文`, async () => {
                const { r, out } = await captureErr(() => make('plain boom')(REQ, {}))
                assert.match(out, /\] failed: plain boom$/m)
                assert.ok(!out.includes('undefined'), out)
                assert.deepEqual([r.ok, r.error, r.code], [false, 'plain boom', 'UNKNOWN'])
            })

            it(`${name}：Error reject → console 記其 message（既有行為不變）`, async () => {
                const { r, out } = await captureErr(() => make(new Error('real error'))(REQ, {}))
                assert.match(out, /\] failed: real error$/m)
                assert.equal(r.error, 'real error')
            })

            it(`${name}：null／undefined／無訊息 reject → 不拋錯，console 與回應皆為 unknown error`, async () => {
                for (const v of [null, undefined, new Error('')]) {
                    const { r, out } = await captureErr(() => make(v)(REQ, {}))
                    assert.match(out, /\] failed: unknown error$/m, String(v))
                    assert.equal(r.error, 'unknown error')
                }
            })
        }

        it('chromeRoute（Chrome 已關閉）＋字串 reject：不因對原始型別賦值而拋 TypeError，歸類為 CHROME_NOT_OPEN', async () => {
            const { r, out } = await captureErr(() => chromeRoute('chr/x', chromeStub(false, 'plain boom'), async () => 1)(REQ, {}))
            assert.deepEqual([r.ok, r.error, r.code, r.retry], [false, 'plain boom', 'CHROME_NOT_OPEN', 'after_recovery'])
            assert.match(out, /\] failed: plain boom$/m)
        })

        it('chromeRoute（Chrome 已關閉）＋ null reject：同上不拋錯', async () => {
            const { r } = await captureErr(() => chromeRoute('chr/x', chromeStub(false, null), async () => 1)(REQ, {}))
            assert.deepEqual([r.ok, r.code], [false, 'CHROME_NOT_OPEN'])
        })

        it('chromeRoute（Chrome 已關閉）＋ Error reject：照舊補 chromeState（既有行為不變）', async () => {
            const e = new Error('page died')
            const { r } = await captureErr(() => chromeRoute('chr/x', chromeStub(false, e), async () => 1)(REQ, {}))
            assert.equal(e.chromeState, 'closed')
            assert.equal(r.code, 'CHROME_NOT_OPEN')
        })

        it('chromeRoute（Chrome 已關閉）＋函式作為 reject 值：與物件同樣就地補 chromeState，不另包成新 Error', async () => {
            const f = Object.assign(() => {}, { note: 'fn reject' })
            const { r } = await captureErr(() => chromeRoute('chr/x', chromeStub(false, f), async () => 1)(REQ, {}))
            assert.equal(f.chromeState, 'closed')
            assert.equal(r.code, 'CHROME_NOT_OPEN')
        })

        it('chromeRoute（Chrome 已關閉）＋錯誤已帶 chromeState：不覆寫既有標籤（照 err0 原樣傳出）', async () => {
            const e = new Error('starting up')
            e.chromeState = 'starting'
            const { r } = await captureErr(() => chromeRoute('chr/x', chromeStub(false, e), async () => 1)(REQ, {}))
            assert.equal(e.chromeState, 'starting')
            assert.deepEqual([r.code, r.retry], ['CHROME_NOT_OPEN', 'after_recovery'])
        })
    })

})
