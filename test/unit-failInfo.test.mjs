// unit：src/util/failInfo.mjs（失敗之分類）與 src/util/failCode.mjs（關卡之 kind 轉為對外代碼）
//
// spec：帳本 FAIL-01。error 會送給請求端，故一律為固定文字；分類只看錯誤之標記（code、name、chromeState）與文字開頭。
// 期望值皆為本檔寫死之常數，不取自 src。

import assert from 'node:assert/strict'
import failInfo, { isScriptError } from '../src/util/failInfo.mjs'
import failCode from '../src/util/failCode.mjs'

const CLOSED = { code: 'CHROME_NOT_OPEN', status: 503, retry: 'after_recovery', error: 'chrome is not open' }
const TIMEOUT = { code: 'TIMEOUT', status: 504, retry: 'after_1s', error: 'the operation timed out' }
const BAD_KEY = { code: 'VALIDATION', status: 400, retry: 'never', error: '"keys" has an unknown key name' }
const UNKNOWN = { code: 'UNKNOWN', status: 500, retry: 'never', error: 'the operation failed' }

const err = (message, props = {}) => Object.assign(new Error(message), props)
const thrower = {
    get() {
        throw new Error('getter boom')
    }
}

describe('unit-failInfo', () => {

    describe('C1 名額之失敗、關閉失敗（依 code）', () => {
        for (const [code, want] of [
            ['E_CLOSE_FAILED', { code: 'CLOSE_FAILED', status: 500, retry: 'never', error: 'failed to close chrome' }],
            ['E_LANE_BUSY', { code: 'BUSY', status: 503, retry: 'after_1s', error: 'too many operations are waiting' }],
            ['E_LANE_TIMEOUT', { code: 'QUEUE_TIMEOUT', status: 503, retry: 'after_1s', error: 'the operation did not start in time' }],
            ['E_LANE_STOP', { code: 'STOPPING', status: 503, retry: 'after_1s', error: 'the server is stopping' }],
            ['E_LANE_LEFT', { code: 'ABORTED', status: 499, retry: 'never', error: 'the caller left before the operation started' }],
        ]) {
            it(`${code} → ${want.code}／${want.status}（文字固定，不取錯誤自己之訊息；Chrome 已關閉時亦同）`, () => {
                assert.deepEqual(failInfo(err('another text', { code })), want)
                assert.deepEqual(failInfo(err('another text', { code }), { isOpen: false }), want)
            })
        }

        it('回傳為新物件：改寫回傳值不影響其後之結果', () => {
            const a = failInfo(err('x', { code: 'E_LANE_BUSY' }))
            a.error = 'changed'
            assert.equal(failInfo(err('x', { code: 'E_LANE_BUSY' })).error, 'too many operations are waiting')
        })

        it('物件原型上之名稱（toString、constructor）不被當成名額之代碼', () => {
            for (const code of ['toString', 'constructor', '__proto__']) assert.deepEqual(failInfo(err('x', { code })), UNKNOWN, code)
        })
    })

    describe('C1 Chrome 未開啟', () => {
        it('任何 chromeState 標籤 → CHROME_NOT_OPEN，不看文字', () => {
            for (const chromeState of ['closed', 'dead', 'whatever']) assert.deepEqual(failInfo(err('x', { chromeState })), CLOSED, chromeState)
        })
        it('chromeState 標籤優先於 code 與鍵名錯誤（Chrome 已關閉時之逾時仍屬 CHROME_NOT_OPEN）', () => {
            assert.deepEqual(failInfo(err('evaluate timeout[5000ms]', { chromeState: 'closed', code: 'TIMEOUT' })), CLOSED)
            assert.deepEqual(failInfo(err('Unknown key: "abc"', { chromeState: 'closed' })), CLOSED)
        })
        it('捕捉當下 Chrome 已非開啟（isOpen 為 false）→ CHROME_NOT_OPEN，任何拒絕值皆同；未給或為 true 者不影響', () => {
            for (const v of [err('plain'), err('x', { code: 'TIMEOUT' }), 'plain', null, undefined, 5]) assert.deepEqual(failInfo(v, { isOpen: false }), CLOSED, String(v))
            assert.deepEqual(failInfo(err('plain'), { isOpen: true }), UNKNOWN)
            assert.deepEqual(failInfo(err('plain'), {}), UNKNOWN)
        })
        it('文字開頭符合者（可帶 <物件>.<方法>: 前綴）→ CHROME_NOT_OPEN；字串型之拒絕值同', () => {
            for (const text of [
                'Target page, context or browser has been closed',
                'Target crashed',
                'Page crashed',
                'Page has been closed',
                'Navigation failed because page crashed!',
                'Navigation failed because page was closed!',
                'Execution context was destroyed, most likely because of a navigation',
            ]) {
                for (const pre of ['', 'page.goto: ', 'mouse.move: ']) {
                    assert.deepEqual(failInfo(err(pre + text)), CLOSED, pre + text)
                    assert.deepEqual(failInfo(pre + text), CLOSED, pre + text)
                }
            }
            assert.deepEqual(failInfo(err('chrome closed')), CLOSED)
        })
        it('同樣字樣不在開頭者不算；chrome closed 須全文相等；已不使用之舊字樣不算', () => {
            for (const text of [
                'x Target crashed',
                'page.goto: x: Target crashed',
                'a.b.c: Target crashed',
                'Error: Page has been closed',
                'chrome closed by someone',
                'the chrome closed',
                'chrome dead',
                'Target closed',
                'Target browser has been crashed',
                'browser has been disconnected',
                'Navigation failed because of something',
            ]) assert.deepEqual(failInfo(err(text)), UNKNOWN, text)
        })
    })

    describe('C1 逾時（依 code、name，不看文字）', () => {
        it('本套件自己之逾時文字與固定文字原樣送出', () => {
            for (const [text, code] of [
                ['evaluate timeout[5000ms]', 'TIMEOUT'],
                ['chrome/mouse/drag timeout[10000ms]', 'TIMEOUT'],
                ['context.newPage timeout[5000ms]', 'TIMEOUT'],
                ['reuse-navigate timeout[16000ms]', 'TIMEOUT'],
                ['launchPersistentContext timeout[20000ms]', 'TIMEOUT'],
                ['xdotool timeout', 'TIMEOUT'],
                ['import timeout', 'TIMEOUT'],
                ['browser launch timed out', 'E_LAUNCH_TIMEOUT'],
            ]) assert.deepEqual(failInfo(err(text, { code })), { ...TIMEOUT, error: text }, text)
        })
        it('code 為 TIMEOUT 而文字不合格式 → the operation timed out', () => {
            for (const text of [
                'xdotool stalled',
                'evaluate timeout[5000ms] at C:/somewhere',
                'x evaluate timeout[5000ms]\nsecond line',
                ' evaluate timeout[5000ms]',
                'timeout[5000ms]',
                'evaluate timeout[ms]',
                'evaluate timeout 5s',
                `${'a'.repeat(61)} timeout[5000ms]`,
                '',
            ]) assert.deepEqual(failInfo(err(text, { code: 'TIMEOUT' })), TIMEOUT, JSON.stringify(text))
            assert.deepEqual(failInfo(err(`${'a'.repeat(60)} timeout[5000ms]`, { code: 'TIMEOUT' })).error, `${'a'.repeat(60)} timeout[5000ms]`)
        })
        it('符合格式而 code 不是 TIMEOUT 者不原樣送出（E_LAUNCH_TIMEOUT、TimeoutError）', () => {
            assert.deepEqual(failInfo(err('evaluate timeout[5000ms]', { code: 'E_LAUNCH_TIMEOUT' })), TIMEOUT)
            assert.deepEqual(failInfo(err('evaluate timeout[5000ms]', { name: 'TimeoutError' })), TIMEOUT)
        })
        it('name 為 TimeoutError（Playwright 自己之逾時）→ the operation timed out，不帶原文', () => {
            assert.deepEqual(failInfo(err('page.screenshot: Timeout 5000ms exceeded.\nCall log: …', { name: 'TimeoutError' })), TIMEOUT)
            assert.deepEqual(failInfo({ name: 'TimeoutError' }), TIMEOUT)
        })
        it('code 為 timeout（小寫）、TIMEOUTS 等近似值不算（嚴格相等）', () => {
            for (const code of ['timeout', 'TIMEOUTS', ' TIMEOUT', ['TIMEOUT']]) assert.deepEqual(failInfo(err('plain', { code })), UNKNOWN, String(code))
        })
        it('只有文字含 timeout、timed out 者不算：網址、鍵名、一般訊息、字串型之拒絕值', () => {
            assert.deepEqual(failInfo(err('Timeout 30000ms exceeded', { code: 'ECONNRESET' })), UNKNOWN)
            assert.deepEqual(failInfo('socket timed out'), UNKNOWN)
            assert.deepEqual(failInfo('connect timeout'), UNKNOWN)
            assert.deepEqual(failInfo(err('evaluate timeout[5000ms]')), UNKNOWN)
            assert.deepEqual(failInfo(err('page.goto: net::ERR_NAME_NOT_RESOLVED at https://timeout.example/timeout?timeout=1')), { ...UNKNOWN, error: 'navigation failed: net::ERR_NAME_NOT_RESOLVED' })
            assert.deepEqual(failInfo(err('keyboard.press: Unknown key: "timeout"')), BAD_KEY)
        })
    })

    describe('C1 鍵名不認得', () => {
        it('文字開頭為 Unknown key:（可帶前綴）或 xdotoolToAhk: → 400 VALIDATION，不含所送之鍵名', () => {
            for (const text of ['Unknown key: "abc"', 'keyboard.press: Unknown key: "abc"', 'xdotoolToAhk: unknown key "abc"']) assert.deepEqual(failInfo(err(text)), BAD_KEY, text)
        })
        it('不在開頭者不算', () => {
            for (const text of ['x Unknown key: "abc"', 'Unknown key', 'keyboard.press: xdotoolToAhk: x', 'x xdotoolToAhk: x']) assert.deepEqual(failInfo(err(text)), UNKNOWN, text)
        })
    })

    describe('C1 其餘：可原樣送出之固定文字、導頁失敗、版本不符', () => {
        const FIXED = [
            'cannot create user data folder',
            'browser launch failed',
            'browser launch hook failed',
            'unsupported environment: PWDEBUG',
            'unsupported environment: SELENIUM_REMOTE_URL',
            'logon guard: bad password attempts unreadable, launch refused',
            'logon guard: bad password attempts not zero, launch refused',
            'xdotool failed',
            'xdotool unavailable',
            'import failed',
            'import unavailable',
        ]
        it('固定文字全文相等者原樣送出；前後接其他文字者為 the operation failed', () => {
            for (const text of FIXED) {
                assert.deepEqual(failInfo(err(text)), { ...UNKNOWN, error: text }, text)
                for (const near of [`${text}: C:/somewhere/secret`, `x ${text}`, `${text} `]) assert.deepEqual(failInfo(err(near)), UNKNOWN, near)
            }
        })
        it('固定文字之判定不看 code（建夾失敗帶原錯誤碼）', () => {
            assert.deepEqual(failInfo(err('cannot create user data folder', { code: 'EEXIST' })), { ...UNKNOWN, error: 'cannot create user data folder' })
        })
        it('受管瀏覽器未安裝（E_BROWSER_MISSING）之文字不原樣送出', () => {
            assert.deepEqual(failInfo(err('managed browser (headless-shell) is not installed: run ensureChromium()', { code: 'E_BROWSER_MISSING' })), UNKNOWN)
        })
        it('playwright-core 版本不符（E_PW_VERSION）：固定文字，不帶版本號', () => {
            assert.deepEqual(failInfo(err('playwright-core 9.9.9 does not match 1.2.3', { code: 'E_PW_VERSION' })), { ...UNKNOWN, error: 'playwright-core version does not match w-playwright' })
        })
        it('導頁失敗：只取 net::ERR_ 之代碼，不帶網址', () => {
            const net = (error) => ({ ...UNKNOWN, error })
            assert.deepEqual(failInfo(err('page.goto: net::ERR_CONNECTION_REFUSED at http://127.0.0.1:1/?token=SECRET\nCall log:\n  - navigating')), net('navigation failed: net::ERR_CONNECTION_REFUSED'))
            assert.deepEqual(failInfo(err('page.goto: net::ERR_HTTP2_PROTOCOL_ERROR')), net('navigation failed: net::ERR_HTTP2_PROTOCOL_ERROR'))
            for (const text of ['net::ERR_ABORTED at x', 'x page.goto: net::ERR_ABORTED', 'page.goto: net::ERR_', 'page.goto: net::ERR_abc', 'page.goto: net::ERR_ABORTEDsecret', 'page.goto: Invalid url']) assert.deepEqual(failInfo(err(text)), UNKNOWN, text)
        })
        it('無訊息、一般錯誤 → the operation failed，不含原文', () => {
            for (const v of [err(''), err('spawn xdotool ENOENT'), err('C:/Users/someone/secret.txt'), err('top', { cause: err('inner') })]) assert.deepEqual(failInfo(v), UNKNOWN, v.message)
        })
    })

    describe('C2 對任意之拒絕值不拋錯', () => {
        it('null、undefined、空字串、字串、數字、BigInt、Symbol、函式、一般物件 → 固定文字', () => {
            for (const v of [null, undefined, '', 'plain text', 504, 0, 5n, Symbol('x'), () => {}, {}, { message: 504 }, { a: 1 }]) assert.deepEqual(failInfo(v), UNKNOWN, String(typeof v))
        })
        it('已撤銷之 Proxy → 固定文字', () => {
            const { proxy, revoke } = Proxy.revocable({}, {})
            revoke()
            assert.deepEqual(failInfo(proxy), UNKNOWN)
        })
        it('message 之存取器拋錯 → 固定文字', () => {
            assert.deepEqual(failInfo(Object.defineProperty({}, 'message', thrower)), UNKNOWN)
        })
        it('code、name、chromeState 之存取器各自拋錯者視為沒有該標記，其餘照判', () => {
            const e = err('plain')
            for (const k of ['code', 'name', 'chromeState']) Object.defineProperty(e, k, thrower)
            assert.deepEqual(failInfo(e), UNKNOWN)
            assert.deepEqual(failInfo(Object.defineProperty(err('x', { name: 'TimeoutError' }), 'code', thrower)), TIMEOUT)
            assert.deepEqual(failInfo(Object.defineProperty(err('evaluate timeout[5000ms]', { code: 'TIMEOUT' }), 'chromeState', thrower)), { ...TIMEOUT, error: 'evaluate timeout[5000ms]' })
        })
    })

    describe('isScriptError：頁內腳本自己之錯誤', () => {
        const of = (e, opt) => isScriptError(e, failInfo(e, opt))
        it('腳本拋出者皆是：任何文字、名為 TimeoutError、鍵名錯誤字樣', () => {
            for (const e of [err('ReferenceError: foo is not defined'), err('request timeout'), err('my Target is closed'), err('x', { name: 'TimeoutError' }), err('Unknown key: "a"'), err('x', { code: 'E_LAUNCH_TIMEOUT' }), 'plain', null]) assert.equal(of(e), true, String(e))
        })
        it('名額之失敗、code 為 TIMEOUT 者、Chrome 已關閉者皆否', () => {
            for (const code of ['E_LANE_BUSY', 'E_LANE_TIMEOUT', 'E_LANE_STOP', 'E_LANE_LEFT', 'TIMEOUT']) assert.equal(of(err('x', { code })), false, code)
            assert.equal(of(err('page.evaluate: Execution context was destroyed')), false)
            assert.equal(of(err('x'), { isOpen: false }), false)
        })
    })

    describe('failCode：關卡之 kind 轉為對外代碼', () => {
        it('各種類之代碼', () => {
            for (const [kind, can, want] of [
                ['unauthorized', undefined, 'UNAUTHORIZED'],
                ['badHost', undefined, 'FORBIDDEN_HOST'],
                ['badOrigin', undefined, 'FORBIDDEN_ORIGIN'],
                ['forbidden', 'evaluate', 'EVALUATE_DISABLED'],
                ['forbidden', 'system', 'SYSTEM_DISABLED'],
                ['forbidden', 'systen', 'FORBIDDEN'],
                ['forbidden', 'toString', 'FORBIDDEN'],
                ['forbidden', undefined, 'FORBIDDEN'],
                ['undeclared', undefined, 'UNDECLARED'],
                ['bodyTooLarge', undefined, 'BODY_TOO_LARGE'],
                ['bodyTimeout', undefined, 'BODY_TIMEOUT'],
                ['badRequest', undefined, 'BAD_REQUEST'],
                ['badMediaType', undefined, 'BAD_MEDIA_TYPE'],
                ['badResponse', undefined, 'BAD_RESPONSE'],
                ['notFound', undefined, 'NOT_FOUND'],
                ['handlerError', undefined, 'HANDLER_ERROR'],
                ['aborted', undefined, 'ABORTED'],
                ['constructor', undefined, 'CONSTRUCTOR'],
                ['QUEUE_TIMEOUT', undefined, 'QUEUE_TIMEOUT'],
                ['CHROME_NOT_OPEN', 'evaluate', 'CHROME_NOT_OPEN'],
            ]) assert.equal(failCode(kind, can), want, `${kind} ${can}`)
        })
    })

})
