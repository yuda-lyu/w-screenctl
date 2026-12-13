// 錯誤分類：把任意 Error 物件分類成 { retry, code }
//
// 設計目標：給 caller 看的 retry hint 與一個穩定 code 寫程式分支用。
// 規則最小集，只覆蓋 caller 真實會遇到的幾種情境。
//
// retry: 'never' | 'after_500ms' | 'after_1s' | 'after_recovery'
//
// 判定依據（依序）：
//   1. err.chromeState 標籤（ChromeManager 拋的錯）→ CHROME_NOT_OPEN
//   2. 訊息符合 Chrome 已關閉／崩潰之字樣 → CHROME_NOT_OPEN
//   3. err.code 嚴格等於 'TIMEOUT'（wsemi pmTimeout 與 bkLinux 固定詞彙之逾時錯誤皆帶此標記），或訊息含 timeout 字樣（Playwright 等外部逾時）→ TIMEOUT
// 取訊息與讀標籤皆不得因 reject 值之型別（字串、null、已撤銷之 Proxy、getter 拋錯）而使分類本身拋錯

import { errText } from './errText.mjs'

const RE_CHROME = /chrome (closed|dead)|Target.*(closed|crashed)|browser has been disconnected|Execution context was destroyed/i
const RE_TIMEOUT = /timeout|timed?\s?out/i

// 讀取標籤：reject 值可能是原始值或會拋錯之物件（getter、已撤銷之 Proxy），一律視為「無標籤」
function tag(err, key) {
    try {
        return err ? err[key] : undefined
    }
    catch {
        return undefined
    }
}

export function classify(err) {
    // err.chromeState 標籤（ChromeManager 拋的錯）：closed / 其他非 open
    if (tag(err, 'chromeState')) {
        return { retry: 'after_recovery', code: 'CHROME_NOT_OPEN' }
    }
    const msg = errText(err)
    if (RE_CHROME.test(msg)) return { retry: 'after_recovery', code: 'CHROME_NOT_OPEN' }
    if (tag(err, 'code') === 'TIMEOUT' || RE_TIMEOUT.test(msg)) return { retry: 'after_1s', code: 'TIMEOUT' }
    return { retry: 'never', code: 'UNKNOWN' }
}
