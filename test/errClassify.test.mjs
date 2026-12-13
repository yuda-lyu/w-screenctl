import assert from 'node:assert/strict'
import { classify } from '../src/util/errClassify.mjs'

describe('errClassify', () => {

    describe('chromeState 標籤優先', () => {
        it('closed → after_recovery / CHROME_NOT_OPEN', () => {
            const e = new Error('x'); e.chromeState = 'closed'
            assert.deepEqual(classify(e), { retry: 'after_recovery', code: 'CHROME_NOT_OPEN' })
        })
        it('任何 chromeState 標籤 → CHROME_NOT_OPEN', () => {
            const e = new Error('x'); e.chromeState = 'whatever'
            assert.deepEqual(classify(e), { retry: 'after_recovery', code: 'CHROME_NOT_OPEN' })
        })
    })

    describe('message regex（chromeState 沒帶時）', () => {
        it('"chrome closed" → CHROME_NOT_OPEN', () => {
            assert.equal(classify(new Error('chrome closed')).code, 'CHROME_NOT_OPEN')
        })
        it('"chrome dead" → CHROME_NOT_OPEN', () => {
            assert.equal(classify(new Error('chrome dead')).code, 'CHROME_NOT_OPEN')
        })
        it('Playwright Target closed → CHROME_NOT_OPEN', () => {
            assert.equal(classify(new Error('Target page, context or browser has been closed')).code, 'CHROME_NOT_OPEN')
        })
        it('Playwright Target crashed → CHROME_NOT_OPEN', () => {
            assert.equal(classify(new Error('Target browser has been crashed')).code, 'CHROME_NOT_OPEN')
        })
        it('Playwright disconnected → CHROME_NOT_OPEN', () => {
            assert.equal(classify(new Error('browser has been disconnected')).code, 'CHROME_NOT_OPEN')
        })
        it('Execution context destroyed → CHROME_NOT_OPEN', () => {
            assert.equal(classify(new Error('Execution context was destroyed')).code, 'CHROME_NOT_OPEN')
        })
        it('timeout → after_1s / TIMEOUT', () => {
            assert.deepEqual(classify(new Error('Timeout 30000ms exceeded')), { retry: 'after_1s', code: 'TIMEOUT' })
        })
        it('evaluate timeout → TIMEOUT', () => {
            assert.equal(classify(new Error('evaluate timeout 5s')).code, 'TIMEOUT')
        })
    })

    // SC-D2：後端逾時之錯誤帶 code === 'TIMEOUT'（pmTimeout 與 bkLinux 之固定詞彙錯誤皆如此），歸類取該標記，不依賴訊息文字
    describe('SC-D2 err.code === "TIMEOUT" 標籤', () => {
        it('code 為 TIMEOUT 而訊息不含任何 timeout 字樣 → after_1s / TIMEOUT', () => {
            const e = new Error('xdotool stalled')
            e.code = 'TIMEOUT'
            assert.deepEqual(classify(e), { retry: 'after_1s', code: 'TIMEOUT' })
        })
        it('code 為其他值而訊息含 timeout → 仍依訊息歸 TIMEOUT（既有行為不變）', () => {
            const e = new Error('Timeout 30000ms exceeded')
            e.code = 'ECONNRESET'
            assert.equal(classify(e).code, 'TIMEOUT')
        })
        it('chromeState 標籤優先於 code（Chrome 已關閉時之逾時仍屬 CHROME_NOT_OPEN）', () => {
            const e = new Error('x')
            e.code = 'TIMEOUT'
            e.chromeState = 'closed'
            assert.equal(classify(e).code, 'CHROME_NOT_OPEN')
        })
        it('code 為 timeout（小寫）或 TIMEOUTS 不算（嚴格相等）', () => {
            for (const c of ['timeout', 'TIMEOUTS', ' TIMEOUT']) {
                const e = new Error('plain')
                e.code = c
                assert.equal(classify(e).code, 'UNKNOWN', c)
            }
        })
    })

    // SC-D4／SC-4（訊息取得改用 wsemi getErrorMessage）：取訊息與讀標籤皆不得因 reject 值之型別或取值拋錯而使分類本身拋錯
    describe('SC-D4 對不可信之 reject 值不拋錯', () => {
        it('message 之 getter 拋錯 → UNKNOWN，不拋錯', () => {
            const evil = {}
            const thrower = {
                get() {
                    throw new Error('boom')
                }
            }
            Object.defineProperty(evil, 'message', thrower)
            assert.deepEqual(classify(evil), { retry: 'never', code: 'UNKNOWN' })
        })
        it('chromeState 與 code 之 getter 拋錯 → 視為無標籤，不拋錯', () => {
            const evil = new Error('plain')
            const thrower = {
                get() {
                    throw new Error('boom')
                }
            }
            Object.defineProperty(evil, 'chromeState', thrower)
            Object.defineProperty(evil, 'code', thrower)
            assert.deepEqual(classify(evil), { retry: 'never', code: 'UNKNOWN' })
        })
        it('已撤銷之 Proxy → UNKNOWN，不拋錯', () => {
            const { proxy, revoke } = Proxy.revocable({}, {})
            revoke()
            assert.deepEqual(classify(proxy), { retry: 'never', code: 'UNKNOWN' })
        })
        it('字串與數字 reject 取其文字分類（字串含 timeout 字樣 → TIMEOUT）', () => {
            assert.equal(classify('connect timeout').code, 'TIMEOUT')
            assert.equal(classify(504).code, 'UNKNOWN')
        })
        it('物件 reject 之 message 為非字串（數字）→ 取其文字，不拋錯', () => {
            assert.equal(classify({ message: 504 }).code, 'UNKNOWN')
        })
    })

    describe('未匹配 → never / UNKNOWN', () => {
        it('random error → UNKNOWN', () => {
            assert.deepEqual(classify(new Error('xdotool not found')), { retry: 'never', code: 'UNKNOWN' })
        })
        it('empty message → UNKNOWN', () => {
            assert.deepEqual(classify(new Error('')), { retry: 'never', code: 'UNKNOWN' })
        })
        it('null → UNKNOWN', () => {
            assert.deepEqual(classify(null), { retry: 'never', code: 'UNKNOWN' })
        })
        it('undefined → UNKNOWN', () => {
            assert.deepEqual(classify(undefined), { retry: 'never', code: 'UNKNOWN' })
        })
        it('plain string → UNKNOWN（除非含 timeout 等關鍵字）', () => {
            assert.deepEqual(classify('plain text'), { retry: 'never', code: 'UNKNOWN' })
        })
        it('string containing "timeout" still hit TIMEOUT', () => {
            assert.equal(classify('something timed out').code, 'TIMEOUT')
        })
    })

})
