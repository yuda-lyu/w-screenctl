// 停止訊號之監聽與行程之結束：本套件唯一之處
//
// 同一行程可有多個伺服器實例。結束行程會中斷尚未收尾者（例如正在關閉之 Chrome），故全部執行中之實例都收尾完成（或各自逾時）後才結束。
// 登記以模組為單位：同一行程載入兩份本套件者（例如不同路徑各裝一份），兩份之間互不知情。

import pmTimeout from 'wsemi/src/pmTimeout.mjs'

// 一個實例收尾之時限，須 ≥ chromeManager 內啟動時限 20s＋清理寬限 30s＝50s；逾時者由作業系統回收 Chrome
const TIMEOUT_SHUTDOWN = 60000

// 收尾之輪數上限：每輪收尾當時尚未收尾者。持續有新實例登記時（例如停止後自動另起一個者）仍能結束
const MAX_ROUNDS = 20

const running = new Set() // 執行中之實例，各以其收尾函數代表
let isExiting = false

const onSignal = (signal) => exitAll(signal)

/**
 * 實例開始執行：登記其收尾函數；第一個登記時才監聽停止訊號
 *
 * @param {Function} finish 收尾函數，回傳 Promise，不拋錯；同一實例每次須給同一個函數
 */
export function listenExit(finish) {
    if (running.size === 0) {
        process.once('SIGTERM', onSignal)
        process.once('SIGINT', onSignal)
    }
    running.add(finish)
}

/**
 * 實例已停止：移除其登記；沒有執行中之實例時移除監聽，不再因訊號結束行程
 *
 * @param {Function} finish 登記時所給之收尾函數
 */
export function unlistenExit(finish) {
    running.delete(finish)
    if (running.size > 0) return
    process.off('SIGTERM', onSignal)
    process.off('SIGINT', onSignal)
}

/**
 * 全部執行中之實例收尾後結束行程：皆於時限內完成者離開碼為 0，任一逾時者為 1。收尾期間再次呼叫者立即返回
 *
 * 收尾期間才登記之實例，於先前者完成（或逾時）後一併收尾，直到沒有為止；每個實例只收尾一次。達輪數上限而仍有尚未收尾者，離開碼為 1
 *
 * @param {String} signal 停止之原因（訊號名稱，或 `manual`）
 * @param {Function} [finish] 要求結束之實例之收尾函數；該實例已停止（不在登記內）者亦收尾
 * @returns {Promise<void>}
 */
export default async function exitAll(signal, finish) {
    if (isExiting) return
    isExiting = true
    console.log(`[${signal}] shutting down...`)

    const done = new Set() // 已開始收尾者
    const getLeft = () => [...running].filter((fn) => !done.has(fn))
    let isOk = true
    const finishOne = async (fn) => {
        done.add(fn)
        try {
            await pmTimeout(fn(), TIMEOUT_SHUTDOWN, { label: 'shutdown' })
        }
        catch {
            console.error('[shutdown] hard timeout 60s, force exit')
            isOk = false
        }
    }

    let todo = [...new Set(finish ? [...running, finish] : running)]
    for (let i = 0; i < MAX_ROUNDS && todo.length > 0; i++) {
        await Promise.all(todo.map(finishOne))
        todo = getLeft()
    }

    isExiting = false
    process.exit(isOk && todo.length === 0 ? 0 : 1)
}
