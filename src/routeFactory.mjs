import { classify } from './util/errClassify.mjs'
import { errText } from './util/errText.mjs'


// 把 Error 轉成統一的 { ok, error, code, retry } 響應
// 訊息經 errText（wsemi getErrorMessage）：字串型 reject 回原文，null／undefined／空訊息回固定之 `unknown error`，取訊息本身不拋錯
export function errResponse(err) {
    const msg = errText(err)
    const { retry, code } = classify(err)
    return { ok: false, error: msg, code, retry }
}

// 系統級後端之錯誤（含固定詞彙之 bkLinux 錯誤）與 Chrome 路由錯誤共用之紀錄行：`[<路由名>] failed: <訊息>`
function logFailure(name, err) {
    console.error(`[${name}] failed:`, errText(err))
}

// systemRoute：不需要 chrome instance（mouse/keyboard/screenshot 系統級）
export function systemRoute(name, fn) {
    return async (request, h) => {
        try {
            return await fn(request.payload || {}, h)
        }
        catch (err) {
            logFailure(name, err)
            return errResponse(err)
        }
    }
}

// 為「Chrome 已非 open」之失敗補上 chromeState 標籤，讓 classify 命中；
// reject 值可能是原始值（字串、null）、凍結物件或已撤銷之 Proxy——無法於其上賦值時，改包成帶標籤之 Error（訊息取自原值）
function tagClosed(err) {
    if (err !== null && (typeof err === 'object' || typeof err === 'function')) {
        try {
            err.chromeState = 'closed'
            return err
        }
        catch {}
    }
    const wrapped = new Error(errText(err))
    wrapped.chromeState = 'closed'
    return wrapped
}

function hasChromeState(err) {
    try {
        return !!(err && err.chromeState)
    }
    catch {
        return false
    }
}

// chromeRoute：需要 chrome 開啟（page-level mouse/keyboard/screenshot/evaluate/navigate）
//   chromeManager.withPage 會在 state !== open 時拋 chromeState-tagged error，errResponse 轉成正確 retry
//   業務操作期間若 chrome 死亡，補 chromeState 於 catch 內，讓 classify 命中
export function chromeRoute(name, chromeManager, fn) {
    return async (request, h) => {
        try {
            return await chromeManager.withPage((inst) => fn(inst, request.payload || {}, h))
        }
        catch (err0) {
            // 若 catch 時 chrome 已轉非 open，補上 chromeState 給 classify
            const err = !hasChromeState(err0) && !chromeManager.isOpen() ? tagClosed(err0) : err0
            logFailure(name, err)
            return errResponse(err)
        }
    }
}

// lifecycleRoute：直接操作 chromeManager（open/close）
export function lifecycleRoute(name, fn) {
    return async (request, h) => {
        try {
            return await fn(request.payload || {}, h)
        }
        catch (err) {
            logFailure(name, err)
            return errResponse(err)
        }
    }
}
