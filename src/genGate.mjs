import createServGate from 'w-serv-gate/src/createServGate.mjs'
import { ENV_NAMES } from './security.mjs'
import failCode from './util/failCode.mjs'


// 功能關閉者之 error：告知開啟之方法。只用於關卡所拒者；外掛驅動由使用者於外掛關閉者，代碼相同而文字由操作自己給
const TEXT_OF_CODE = {
    EVALUATE_DISABLED: `forbidden: /chrome/evaluate is disabled; enable it with option "enableEvaluate", env ${ENV_NAMES.enableEvaluate}=1 or "node g.mjs --evaluate"`,
    SYSTEM_DISABLED: `forbidden: system-level mouse/keyboard/screenshot endpoints are disabled; enable them with option "enableSystem", env ${ENV_NAMES.enableSystem}=1 (or start without "node g.mjs --no-system")`,
}

// 失敗回覆之唯一形狀：{ ok, error, code, retry }；genFail 之 data 只取認得之兩鍵，不整個送出
function toReply({ kind, msg, can, data }) {
    const code = failCode(kind, can)
    const { scriptError, retry = kind === 'unavailable' ? 'after_1s' : 'never' } = data
    return {
        ok: false,
        error: typeof scriptError === 'string' ? scriptError : (kind === 'forbidden' && TEXT_OF_CODE[code]) || msg,
        code,
        retry,
    }
}

/**
 * 由安全設定建立請求之關卡（w-serv-gate）：Host、Origin、權杖、功能開關之驗證，以及全部失敗之回覆，皆由它負責
 *
 * 掛載次序：`gate.attach(server)` → `gate.route([…])` → `server.start()`。每條路由須寫 `gate`：
 * `'public'` 免權杖；`'login'` 須權杖；`{ can: 'evaluate' }`、`{ can: 'system' }` 須權杖且該功能已開啟
 *
 * @param {Object} sec resolveSecurity 之回傳
 * @param {Object} [opt={}]
 * @param {Boolean} [opt.logDetail] 伺服端紀錄是否輸出例外原文
 * @param {Function} [opt.funLog] 伺服端紀錄之輸出函數，未給則寫主控台
 * @returns {{attach: Function, route: Function, table: Function, tokenOf: Function, resultOf: Function, genFail: Function}}
 */
export default function genGate(sec, { logDetail, funLog } = {}) {
    const isEnabled = { evaluate: sec.evaluate, system: sec.enableSystem }
    return createServGate({
        token: sec.token,
        can: ({ name }) => Object.hasOwn(isEnabled, name) && isEnabled[name] === true, // 不認得之名稱一律拒絕
        allowedHosts: sec.hostCheck ? [...sec.hostSet] : undefined, // 綁非迴路位址且未設 allowedHosts：不限名稱，格式不合與重複者仍拒絕
        allowedOrigins: sec.allowedOrigins,
        toReply,
        tag: 'w-screenctl',
        logDetail,
        funLog,
    })
}
