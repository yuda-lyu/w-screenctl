import getErrorMessage from 'wsemi/src/getErrorMessage.mjs'


// 由任意 reject 值取可讀訊息（錯誤紀錄、對外回應共用之唯一實作）：
//   - 取值委由 wsemi getErrorMessage：永不拋錯（getter 拋錯、已撤銷之 Proxy 皆回空字串）；字串型 reject 回原文；Error 只取 message（不含 cause）
//   - 取不到（null、undefined、空訊息）時回固定詞彙 `unknown error`，不給空字串（紀錄行不致出現 `failed: ` 後面空白，回應 error 不為空）
const UNKNOWN = 'unknown error'

export function errText(err) {
    return getErrorMessage(err) || UNKNOWN
}

export default errText
