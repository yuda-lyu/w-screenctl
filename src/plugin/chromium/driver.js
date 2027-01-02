/* global chrome */
import { genFail } from './link.js'
import pageEval from './pageEval.js'


// chromium 殼：以 chrome.debugger 操作一個分頁，輸入由瀏覽器自己產生。供 Chrome 與 Edge 使用
//
// 各檔匯出後在同一層，故匯入路徑寫 `./`。

const DEBUGGER_VERSION = '1.3'
const MS_DRAG = 100 // 移動後等瀏覽器告知拖放開始之時間
const LEFT = 1 // buttons 之左鍵
const MOUSE_TYPES = { move: 'mouseMoved', down: 'mousePressed', up: 'mouseReleased' }

// 分頁 → 負責它之殼。事件之監聽須於背景程式載入時即登記，背景程式才會因事件而被叫醒
const drivers = new Map()
chrome.debugger.onEvent.addListener((source, method, params) => {
    const d = drivers.get(source.tabId)
    if (d && !source.sessionId) d.onEvent(method, params || {})
})
chrome.debugger.onDetach.addListener((source, reason) => {
    const d = drivers.get(source.tabId)
    if (d) d.onDetach(reason)
})

// 瀏覽器之名稱與版本：取自瀏覽器所列之品牌；沒有認得者為 chromium
async function getBrowser() {
    const { fullVersionList = [] } = await navigator.userAgentData.getHighEntropyValues(['fullVersionList'])
    for (const [name, brand] of [['edge', 'Microsoft Edge'], ['chrome', 'Google Chrome'], ['chromium', 'Chromium']]) {
        const r = fullVersionList.find((v) => v.brand === brand)
        if (r) return { browser: name, version: r.version }
    }
    return { browser: 'chromium', version: 'unknown' }
}

// 例外之文字：同 playwright-core，錯誤物件為其名稱、訊息與堆疊，其餘為值之文字
function getErrorText({ exception, text }) {
    return exception ? exception.description || String(exception.value) : text
}

/**
 * 產生一個殼；一個殼負責一個分頁
 *
 * @returns {Object} attach, detach, info, navigate, screenshot, evaluate, mouse, wheel, key, insertText, openTab, closeTab, onUrl, onLost
 */
export default function createDriver() {
    let tabId = null
    let url = ''
    let frameId = '' // 主框架
    let loaderId = '' // 主框架目前之文件
    let firstLoaderId = '' // 附掛當時之文件：可能有使用者未儲存之內容
    let nRun = 0 // 執行中之操作數
    let nFrames = 0 // 須有畫面之操作數
    let nUnsaved = 0 // 已擋下之離開頁面次數
    let isDialogOpen = false // 使用者自己之操作所引起之離開確認
    let onUrl = () => {}
    let onLost = () => {}
    let commits = [] // 附掛後主框架換過之文件，只留最近數份
    let onCommit = () => {} // 正在等新文件者

    // 拖放：左鍵按住期間由本殼接手，不使作業系統開始拖放
    let drag = null // 拖放中之資料
    let isPressed = false
    let onDrag = null

    const send = (method, params = {}) => chrome.debugger.sendCommand({ tabId }, method, params)

    const setUrl = (v) => {
        if (v === url) return
        url = v
        onUrl(url)
    }

    // ── 事件 ─────────────────────────────────────────────

    const EVENTS = {
        'Page.frameNavigated': ({ frame }) => {
            if (frame.parentId) return
            frameId = frame.id
            loaderId = frame.loaderId
            commits = [...commits.slice(-9), loaderId]
            drag = null
            setUrl(frame.url + (frame.urlFragment || ''))
            onCommit()
        },
        'Page.navigatedWithinDocument': (p) => {
            if (p.frameId === frameId) setUrl(p.url)
        },
        'Page.javascriptDialogOpening': ({ type }) => {
            if (type !== 'beforeunload') return answer(false)
            if (nRun === 0) { // 沒有執行中之指令：使用者自己之操作所引起，留給使用者
                isDialogOpen = true
                return
            }
            if (loaderId !== firstLoaderId) return answer(true)
            nUnsaved += 1
            return answer(false)
        },
        'Page.javascriptDialogClosed': () => {
            isDialogOpen = false
        },
        'Input.dragIntercepted': ({ data }) => {
            if (!isPressed) return send('Input.cancelDragging').catch(() => {}) // 已放開才到：取消，頁面才不會停在拖放中
            drag = data
            if (onDrag) onDrag()
        },
        'Inspector.targetCrashed': () => onLost('crashed'),
    }

    const answer = (accept) => send('Page.handleJavaScriptDialog', { accept }).catch(() => {})

    const onEvent = (method, params) => {
        if (Object.hasOwn(EVENTS, method)) EVENTS[method](params)
    }

    // 瀏覽器中止附掛：使用者按「取消」、分頁關閉，或進入不能控制之頁面（分頁仍在）
    const onDetach = async (reason) => {
        drivers.delete(tabId)
        if (reason === 'canceled_by_user') return onLost('cancelled')
        const isThere = await chrome.tabs.get(tabId).then(() => true, () => false)
        onLost(isThere ? 'unsupported' : 'closed')
    }

    // ── 附掛 ─────────────────────────────────────────────

    const attach = async (id) => {
        tabId = id
        drivers.set(tabId, self)
        try {
            // 背景程式重新啟動者，先前之附掛仍在而不能再附掛一次：以能否下指令為準
            await chrome.debugger.attach({ tabId }, DEBUGGER_VERSION).catch((err) => send('Page.enable').catch(() => {
                throw err
            }))
            await send('Inspector.enable') // 先於其他：已崩潰之分頁由此立即得知，其後各步則沒有回覆
            await send('Page.enable')
            await send('Emulation.setFocusEmulationEnabled', { enabled: true }) // 分頁在背景時仍可截圖與輸入
            const { frameTree: { frame } } = await send('Page.getFrameTree')
            frameId = frame.id
            loaderId = frame.loaderId
            firstLoaderId = loaderId
            url = frame.url + (frame.urlFragment || '')
        }
        catch (err) {
            await detach()
            throw err
        }
    }

    const detach = async () => {
        drivers.delete(tabId)
        await chrome.debugger.detach({ tabId }).catch(() => {})
    }

    const info = async () => {
        const { os } = await chrome.runtime.getPlatformInfo()
        const isFileOk = await chrome.extension.isAllowedFileSchemeAccess()
        const title = tabId === null ? '' : await send('Target.getTargetInfo').then((r) => r.targetInfo.title, () => '')
        return { ...await getBrowser(), platform: os, input: 'native', isFileOk, url, title }
    }

    // ── 操作 ─────────────────────────────────────────────

    // 分頁關閉或解除時，執行中之指令先失敗，onDetach 之事件後到：失敗後再問一次，分頁已不在者以此為失敗之原因
    const isThere = () => send('Target.getTargetInfo').then(() => true, () => false)

    // 每個操作皆經此：使用者自己之離開確認開啟中者立即失敗；執行期間擋下離開未儲存之頁面者，以該原因失敗
    const run = async (fn) => {
        if (isDialogOpen) throw genFail('DIALOG')
        const n = nUnsaved
        nRun += 1
        let r
        try {
            r = await fn()
        }
        catch (err) {
            if (nUnsaved !== n) throw genFail('UNSAVED')
            throw err.code || await isThere() ? err : genFail('GONE')
        }
        finally {
            nRun -= 1
        }
        if (nUnsaved !== n) throw genFail('UNSAVED')
        return r
    }

    // 換成指定之文件時完成（事件可能先於導頁之回覆到達）；先換成別的文件者為失敗。沒有代號者為同一份文件內之改變，不必等
    const waitCommit = (id) => new Promise((resolve, reject) => {
        if (!id || commits.includes(id)) return resolve()
        onCommit = () => {
            onCommit = () => {}
            if (loaderId === id) resolve()
            else reject(genFail('FAILED'))
        }
    })

    const navigate = (to) => run(async () => {
        const r = await send('Page.navigate', { url: to })
        if (r.isDownload) throw genFail('FAILED')
        if (r.errorText) throw genFail('NET', r.errorText)
        await waitCommit(r.loaderId)
        return url
    })

    // 分頁在背景時瀏覽器不產生畫面，截圖與滾動會停住數秒以上：期間開著畫面串流（所送之圖不使用），使其照常產生
    const withFrames = async (fn) => {
        nFrames += 1
        try {
            if (nFrames === 1) await send('Page.startScreencast', { format: 'jpeg', quality: 1, maxWidth: 1, maxHeight: 1 })
            return await fn()
        }
        finally {
            nFrames -= 1
            if (nFrames === 0) await send('Page.stopScreencast').catch(() => {})
        }
    }

    const screenshot = () => run(() => withFrames(async () => {
        const { result } = await send('Runtime.evaluate', { expression: '[innerWidth, innerHeight]', returnByValue: true })
        const [width, height] = result.value
        const { data } = await send('Page.captureScreenshot', { format: 'png' })
        return { data, width, height }
    }))

    const evaluate = (script) => run(async () => {
        const expression = `(${pageEval})(${JSON.stringify(script)})`
        let r
        try {
            r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: true })
        }
        catch (err) {
            const text = String(err && err.message)
            if (text.includes('Object reference chain is too long')) throw genFail('SCRIPT', 'Cannot serialize result: object reference chain is too long.')
            if (text.includes('Promise was collected')) throw genFail('SCRIPT', 'Resulting promise was garbage collected.')
            throw genFail('GONE')
        }
        if (r.exceptionDetails) throw genFail('SCRIPT', getErrorText(r.exceptionDetails))
        return { value: r.result.value }
    })

    const dispatchDrag = (type, { x, y, modifiers }, data = drag) => send('Input.dispatchDragEvent', { type, x, y, modifiers, data })

    const dispatchMouse = ({ type, x, y, button, buttons, clickCount, modifiers }) => send('Input.dispatchMouseEvent', {
        type: MOUSE_TYPES[type],
        x,
        y,
        button,
        buttons,
        modifiers,
        clickCount,
        force: type !== 'up' && buttons > 0 ? 0.5 : 0,
    })

    const move = async (e) => {
        if (drag) return dispatchDrag('dragOver', e)
        if (!isPressed) return dispatchMouse(e)
        const started = new Promise((resolve) => {
            onDrag = resolve
        })
        await dispatchMouse(e)
        await Promise.race([started, new Promise((resolve) => setTimeout(resolve, MS_DRAG))])
        onDrag = null
        if (drag) await dispatchDrag('dragEnter', e)
    }

    const down = async (e) => {
        if (drag) return
        if (e.button === 'left') {
            isPressed = true
            await send('Input.setInterceptDrags', { enabled: true })
        }
        await dispatchMouse(e)
    }

    const up = async (e) => {
        const data = drag
        drag = null
        if (data) await dispatchDrag('drop', e, data)
        else await dispatchMouse(e)
        if (isPressed && !(e.buttons & LEFT)) {
            isPressed = false
            await send('Input.setInterceptDrags', { enabled: false })
        }
    }

    const mouse = (e) => run(() => ({ move, down, up })[e.type](e))

    const wheel = ({ x, y, dx, dy, modifiers }) => run(() => withFrames(() => send('Input.dispatchMouseEvent', { type: 'mouseWheel', x, y, modifiers, deltaX: dx, deltaY: dy })))

    const key = ({ type, key: name, code, keyCode, location, text, modifiers, isRepeat, commands }) => run(async () => {
        const common = { modifiers, windowsVirtualKeyCode: keyCode, code, key: name, location, isKeypad: location === 3 }
        if (type === 'up') return send('Input.dispatchKeyEvent', { ...common, type: 'keyUp' })
        if (code === 'Escape' && drag) { // 拖放中按 Escape 為取消拖放，頁面不會收到此鍵
            drag = null
            return dispatchDrag('dragCancel', { x: 0, y: 0, modifiers }, { items: [], dragOperationsMask: 65535 })
        }
        return send('Input.dispatchKeyEvent', { ...common, type: text ? 'keyDown' : 'rawKeyDown', text, unmodifiedText: text, autoRepeat: isRepeat, commands })
    })

    const insertText = (text) => run(() => send('Input.insertText', { text }))

    // 於受控分頁所在之視窗另開一頁，不切換使用者正在看之分頁
    const openTab = async () => {
        const { windowId } = await chrome.tabs.get(tabId).catch(() => {
            throw genFail('GONE')
        })
        const { id } = await chrome.tabs.create({ windowId, url: 'about:blank', active: false })
        return id
    }

    const closeTab = (id) => chrome.tabs.remove(id).catch(() => {})

    const self = { onEvent, onDetach }

    return {
        attach,
        detach,
        info,
        navigate,
        screenshot,
        evaluate,
        mouse,
        wheel,
        key,
        insertText,
        openTab,
        closeTab,
        onUrl: (fn) => {
            onUrl = fn
        },
        onLost: (fn) => {
            onLost = fn
        },
    }
}
