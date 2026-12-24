/**
 * 頁面級組合鍵切為各鍵，切法與 Playwright 之 `keyboard.press` 相同：逐字元讀取，遇 `+` 且目前之鍵名非空即切開，否則併入鍵名
 *
 * 不以 wsemi 之 split、sep 切：`+` 本身也是鍵名，`Control++` 為 Control 與 +，不是 Control 與兩個空字串。升級 w-playwright 時須重查切法（帳本 LIMIT-01）
 *
 * @param {String} keys 組合鍵，如 `Control+a`
 * @returns {Array<String>} 依按下次序之各鍵；末鍵可為空字串（如 `a+`），與 Playwright 相同
 */
export default function splitKeys(keys) {
    const r = []
    let key = ''
    for (const c of keys) {
        if (c === '+' && key !== '') {
            r.push(key)
            key = ''
        }
        else {
            key += c
        }
    }
    r.push(key)
    return r
}
