// 失敗之種類（關卡之 kind）轉為對外之 code：失敗回覆與操作紀錄共用這一個函數，兩處之代碼因此恆相同

const CODE_OF_CAN = {
    evaluate: 'EVALUATE_DISABLED',
    system: 'SYSTEM_DISABLED',
}
const CODE_OF_KIND = {
    badHost: 'FORBIDDEN_HOST',
    badOrigin: 'FORBIDDEN_ORIGIN',
}

/**
 * 失敗之種類轉為對外之代碼（大寫底線）
 *
 * @param {String} kind 關卡之 kind，或 genFail 所給之大寫代碼（同名）
 * @param {String} [can=''] kind 為 forbidden 時，路由要求之權限名稱
 * @returns {String} 如 `UNAUTHORIZED`、`EVALUATE_DISABLED`、`BODY_TOO_LARGE`
 */
export default function failCode(kind, can = '') {
    if (kind === 'forbidden' && Object.hasOwn(CODE_OF_CAN, can)) return CODE_OF_CAN[can]
    if (Object.hasOwn(CODE_OF_KIND, kind)) return CODE_OF_KIND[kind]
    return kind.replace(/([a-z])([A-Z])/g, '$1_$2').toUpperCase()
}
