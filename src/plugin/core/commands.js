import { isArgs } from './protocol.js'
import { genFail } from './link.js'
import fitImage from './fitImage.js'


// 指令之執行：不看是哪一種瀏覽器，差異全在 driver.js

/**
 * 是否可開啟此網址：http、https、about:blank；file 只在瀏覽器允許外掛存取檔案時
 *
 * @param {String} url 網址
 * @param {Boolean} isFileOk 瀏覽器是否允許外掛存取檔案
 * @returns {Boolean}
 */
export function isUrlOk(url, isFileOk) {
    let u
    try {
        u = new URL(url)
    }
    catch {
        return false
    }
    if (u.href === 'about:blank') return true
    return ['http:', 'https:'].includes(u.protocol) || (u.protocol === 'file:' && isFileOk)
}

// 送出一個輸入事件，並記下按住中之鍵與滑鼠鍵，供結束控制前放開。送出之前即記：送出途中失敗者也可能已按下
// 放開之事件只在確實按住時才送：中途失敗者已由本端放開，伺服器隨後之補做不使頁面多收到一次。
// 同一鍵按下兩次（如 Shift+Shift）者放開亦兩次，故以次數計
async function sendEvent(c, e) {
    const { kind, ...a } = e
    if (kind === 'text') return c.driver.insertText(a.text)
    if (kind === 'wheel') return c.driver.wheel(a)
    if (kind === 'key') {
        const { count = 0 } = c.keys.get(a.code) || {}
        if (a.type === 'down') c.keys.set(a.code, { ...a, count: count + 1 })
        else if (count === 0) return
        else if (count === 1) c.keys.delete(a.code)
        else c.keys.set(a.code, { ...a, count: count - 1 })
        return c.driver.key(a)
    }
    c.x = a.x
    c.y = a.y
    if (a.type === 'down') c.buttons.add(a.button)
    if (a.type === 'up' && !c.buttons.delete(a.button)) return
    return c.driver.mouse(a)
}

const MASK_BUTTON = { left: 1, right: 2, middle: 4 }

/**
 * 放開按住中之全部按鍵與滑鼠鍵；各步之失敗不影響其餘
 *
 * @param {Object} c 控制，見 control.js 之 genControl
 */
export async function releaseAll(c) {
    const keys = [...c.keys.values()].reverse()
    for (const k of keys) {
        c.keys.delete(k.code)
        const { count, ...a } = k
        await c.driver.key({ ...a, type: 'up', text: '', modifiers: 0, isRepeat: false, commands: [] }).catch(() => {})
    }
    for (const button of [...c.buttons]) {
        c.buttons.delete(button)
        const buttons = [...c.buttons].reduce((r, b) => r + MASK_BUTTON[b], 0)
        await c.driver.mouse({ type: 'up', x: c.x, y: c.y, button, buttons, clickCount: 1, modifiers: 0 }).catch(() => {})
    }
}

// 輸入事件依序執行：同一頁只有一組滑鼠與鍵盤，前一則指令做完才做下一則；每個事件之前都看是否仍有效
function runInput(c, events, isLive) {
    const run = async () => {
        try {
            for (const e of events) {
                isLive()
                await sendEvent(c, e)
            }
        }
        catch (err) {
            await releaseAll(c) // 做到一半者不停在按住
            throw err
        }
    }
    const p = c.queue.then(run)
    c.queue = p.catch(() => {})
    return p
}

const RUNS = {
    url: async (c) => ({ url: (await c.driver.info()).url }),
    navigate: async (c, { url }) => {
        const { isFileOk } = await c.driver.info()
        if (!isUrlOk(url, isFileOk)) throw genFail('BAD_URL')
        return { url: await c.driver.navigate(url) }
    },
    screenshot: async (c) => {
        const { data, width, height } = await c.driver.screenshot()
        return { data: await fitImage(data, width, height) }
    },
    evaluate: (c, { script }, { isEvaluate }) => {
        if (!isEvaluate()) throw genFail('EVALUATE_OFF')
        return c.driver.evaluate(script)
    },
    input: async (c, { events }, { isLive }) => {
        await runInput(c, events, isLive)
        return {}
    },
}

/**
 * 執行一則指令；`replace`、`close` 改變的是控制本身，由 control.js 處理
 *
 * @param {Object} c 控制
 * @param {Object} msg cmd 訊息；種類與參數在此自行檢查，不因伺服器已檢查而省略
 * @param {Object} ctx
 * @param {Function} ctx.isLive 已結束、中斷或到期者拋錯
 * @param {Function} ctx.isEvaluate 使用者目前是否允許執行程式碼
 * @returns {Promise<Object>} 結果
 */
export default async function runCommand(c, msg, ctx) {
    if (!Object.hasOwn(RUNS, msg.op) || !isArgs(msg.op, msg.args)) throw genFail('BAD_COMMAND')
    return RUNS[msg.op](c, msg.args, ctx)
}
