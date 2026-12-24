import { errText } from './util/errText.mjs'
import failInfo, { isScriptError } from './util/failInfo.mjs'
import opLimits from './util/opLimits.mjs'
import runLimited from './util/runLimited.mjs'


/**
 * 建立操作路由之包裝：每個操作於自己之名額內計時執行；失敗一律拋 `gate.genFail`，由關卡回覆與記錄
 *
 * 操作之成敗另留於 `request.app.opResult`（`{ ok: true }` 或 `{ ok: false, code }`）供操作紀錄使用：
 * 請求端已離開時，關卡之結果只有「已離開」，沒有操作之成敗
 *
 * @param {Object} gate genGate 之回傳
 * @param {Object} chromeManager Chrome 管理器
 * @returns {{genOp: Function, genPageOp: Function}}
 */
export default function genRouteFactory(gate, chromeManager) {

    const genHandler = (name, lane, call, toFail) => async (request) => {
        const p = request.payload || {}
        const limit = { ms: opLimits.of[name](p), label: name, msRelease: opLimits.release }
        try {
            const r = await lane.run(request, () => runLimited((step) => call(p, step), limit))
            request.app.opResult = { ok: true }
            return r
        }
        catch (err) {
            const fail = toFail(err)
            request.app.opResult = { ok: false, code: fail.code }
            throw gate.genFail(fail.code, fail.status, fail.error, { data: fail.data, cause: err })
        }
    }

    const toOpFail = ({ code, status, retry, error }) => ({ code, status, error, data: { retry } })

    /**
     * 不使用頁面之操作（生命週期、系統級）
     *
     * @param {String} name 路由名，須為 opLimits 所列者
     * @param {Object} lane 名額（genLane 之回傳）
     * @param {Function} fun `(payload, step) => Promise`，step 見 runLimited
     */
    const genOp = (name, lane, fun) => genHandler(name, lane, fun, (err) => toOpFail(failInfo(err)))

    /**
     * 頁面操作：Chrome 未開啟，或操作期間關閉者，為 CHROME_NOT_OPEN
     *
     * @param {String} name 路由名，須為 opLimits 所列者
     * @param {Object} lane 名額
     * @param {Function} fun `(page, payload, step) => Promise`
     * @param {Object} [opt={}]
     * @param {Boolean} [opt.isScript=false] 是否執行請求端之腳本：腳本自己之錯誤屬結果內容，原文回給請求端
     */
    const genPageOp = (name, lane, fun, { isScript = false } = {}) => genHandler(
        name,
        lane,
        (p, step) => chromeManager.withPage(({ page }) => fun(page, p, step)),
        (err) => {
            const info = failInfo(err, { isOpen: chromeManager.isOpen() })
            if (isScript && isScriptError(err, info)) {
                return { code: 'UNKNOWN', status: 500, error: 'the script failed', data: { retry: 'never', scriptError: errText(err) } }
            }
            return toOpFail(info)
        },
    )

    return { genOp, genPageOp }
}
