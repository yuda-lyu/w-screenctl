// 測試輔助：把一次 console 呼叫之引數轉為一行文字
//
// 物件須展開：關卡之紀錄為（標籤, 摘要物件, 例外）；以 String() 轉換只得 [object Object]，
// 內容看不到，「主控台不含某文字」之斷言會恆真
import { inspect } from 'node:util'

export function consoleText(args) {
    return args.map((x) => (typeof x === 'string' ? x : inspect(x, { breakLength: Infinity, depth: 5 }))).join(' ')
}
