// 各操作之時限（毫秒）：只寫在此處
//
// 自操作開始執行起算，不含等候名額之時間；到期回 504 並讓出名額，避免單一操作占用整個服務。
// 操作內部另有較短之時限者（evaluate 與頁面截圖 5000、導頁 15000、Linux 之外部程式 5000 起）先到期。

const MS_MAX = 300000

const fixed = (ms) => () => ms
const byText = (base, perChar) => ({ text }) => Math.min(MS_MAX, base + perChar * text.length)

const lifecycle = fixed(120000) // 須大於 ChromeManager 內各步上限之總和
const page = fixed(10000)
const system = fixed(30000) // Windows 首次使用時須備妥外部程式

export default Object.freeze({

    // 路由名 → 由 payload 得時限之函數
    of: Object.freeze({
        'chrome/open': lifecycle,
        'chrome/delete': lifecycle,
        'chrome/navigate': fixed(20000),
        'chrome/screenshot': page,
        'chrome/evaluate': page,
        'chrome/mouse/click': page,
        'chrome/mouse/dblclick': page,
        'chrome/mouse/drag': page,
        'chrome/mouse/scroll': page,
        'chrome/keyboard/key': page,
        'chrome/keyboard/type': byText(10000, 30),
        'screenshot': system,
        'mouse/click': system,
        'mouse/dblclick': system,
        'mouse/drag': system,
        'mouse/scroll': system,
        'keyboard/key': system,
        'keyboard/type': byText(30000, 100), // Linux 之非 ASCII 字元每字起一次外部程式
    }),

    // 一次補做放開（滑鼠鍵、修飾鍵）之全部呼叫合計，不含在上列時限內
    release: 2000,

})
