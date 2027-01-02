/* global chrome */
// 彈出頁：顯示狀態、填設定、允許與停止。狀態全在背景程式，本頁只顯示
import { toServerOrigin } from './protocol.js'


const MS_REFRESH = 500
const NOTICES = ['stopped', 'released', 'stopping'] // 正常之結束，不以錯誤之顏色顯示

const $ = (id) => document.getElementById(id)
const t = (key) => chrome.i18n.getMessage(key)

const call = async (msg) => {
    const r = await chrome.runtime.sendMessage(msg)
    if (!r || !r.isOk) throw Object.assign(new Error('failed'), { code: r ? r.code : 'page' })
    return r.value
}

// 迴路位址以外之 http：內容不加密，途中可被看見與竄改
const isPlain = (server) => {
    const origin = toServerOrigin(server)
    if (!origin.startsWith('http:')) return false
    const { hostname } = new URL(origin)
    return !(hostname === 'localhost' || hostname === '[::1]' || /^127\./.test(hostname))
}

let isLoaded = false
let ownError = '' // 本頁自己之錯誤（欄位不合），優先於背景程式所記者

const show = (id, text) => {
    $(id).textContent = text
    $(id).hidden = text === ''
}

const render = (v) => {
    document.body.dataset.phase = v.phase
    $('phaseText').textContent = t(`phase_${v.phase}`)
    show('tabTitle', v.tabId === null ? '' : v.title || t('untitled'))
    const code = ownError || v.error
    show('error', code ? t(`error_${code}`) : '')
    $('error').classList.toggle('notice', NOTICES.includes(code))
    $('stop').disabled = v.tabId === null
    $('allow').disabled = v.phase === 'connecting'
    $('token').placeholder = v.hasToken ? t('tokenSaved') : ''
    if (!isLoaded) { // 只填一次：之後以使用者正在輸入者為準
        isLoaded = true
        $('server').value = v.server
        $('evaluate').checked = v.evaluate
    }
    $('plain').hidden = !isPlain($('server').value)
}

const refresh = async () => render(await call({ type: 'view' }))

// 送出一個動作；失敗者顯示原因
const act = async (fn) => {
    ownError = ''
    try {
        await fn()
    }
    catch (err) {
        ownError = err.code || 'page'
    }
    await refresh()
}

$('form').addEventListener('submit', (ev) => {
    ev.preventDefault()
    act(async () => {
        const token = $('token').value.trim()
        await call({ type: 'save', server: $('server').value, ...(token ? { token } : {}) })
        $('token').value = ''
        const [tab] = await chrome.tabs.query({ active: true, currentWindow: true })
        await call({ type: 'allow', tabId: tab.id })
    })
})
$('stop').addEventListener('click', () => act(() => call({ type: 'stop' })))
$('evaluate').addEventListener('change', () => act(() => call({ type: 'save', evaluate: $('evaluate').checked })))
$('server').addEventListener('input', () => {
    $('plain').hidden = !isPlain($('server').value)
})

document.documentElement.lang = chrome.i18n.getUILanguage()
for (const el of document.querySelectorAll('[data-text]')) el.textContent = t(el.dataset.text)

const loop = async () => {
    await refresh().catch(() => {}) // 背景程式正在重新啟動者，下一次再取
    setTimeout(loop, MS_REFRESH)
}
loop()
