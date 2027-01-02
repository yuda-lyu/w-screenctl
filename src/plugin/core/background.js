/* global chrome */
// 外掛之背景程式：把狀態（control.js）接上瀏覽器之儲存、圖示與彈出頁。不看是哪一種瀏覽器，差異全在 driver.js
import createDriver from './driver.js'
import createControl from './control.js'


const BADGES = {
    on: { text: 'ON', color: '#b42318' },
    lost: { text: '…', color: '#b54708' },
    connecting: { text: '…', color: '#475467' },
    idle: { text: '', color: '#475467' },
}

const control = createControl({
    createDriver,
    local: chrome.storage.local,
    session: chrome.storage.session,
    keepAlive: () => chrome.runtime.getPlatformInfo(),
    onChange: ({ phase }) => {
        const { text, color } = BADGES[phase]
        chrome.action.setBadgeText({ text })
        chrome.action.setBadgeBackgroundColor({ color })
    },
})

// 匯出時已填好之位址與配對碼：使用者還沒有自己存過者才採用
async function loadPreset() {
    const { server, token } = await chrome.storage.local.get(['server', 'token'])
    const preset = await fetch(chrome.runtime.getURL('config.json')).then((r) => r.json()).catch(() => ({}))
    for (const [key, saved] of [['server', server], ['token', token]]) {
        if (saved === undefined && typeof preset[key] === 'string') await control.save({ [key]: preset[key] }).catch(() => {})
    }
}

const ready = loadPreset().catch(() => {}).then(() => control.restore())

const ACTIONS = {
    view: () => control.view(),
    save: ({ server, token, evaluate }) => control.save({ server, token, evaluate }),
    allow: ({ tabId }) => control.allow(tabId),
    stop: () => control.stop(),
}

// 只收自己之彈出頁：其他外掛、網頁與內容腳本之訊息一律不處理
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    const isOwn = sender.id === chrome.runtime.id && typeof sender.url === 'string' && sender.url.startsWith(chrome.runtime.getURL(''))
    if (!isOwn || !msg || !Object.hasOwn(ACTIONS, msg.type)) return false
    ready.then(() => ACTIONS[msg.type](msg)).then(
        (value) => sendResponse({ isOk: true, value }),
        (err) => sendResponse({ isOk: false, code: (err && err.code) || 'page' }),
    )
    return true // 非同步回覆
})
