import pmTimeout from 'wsemi/src/pmTimeout.mjs'


/**
 * 於名額之內執行一個操作並計時；失敗或到期時先補做放開（另有短時限），結束後才拋出原本之失敗
 *
 * 名額因此在補做之後才讓出：先讓出的話，下一個拖曳會立刻按下滑鼠鍵，而前一個之補做隨後才到，把它提早放開。
 * 到期只表示不再等待，已送出之動作無法收回；多步操作須於每一步之前看 `step.isLate()`，到期後不再做下一步。
 * 補做亦同：多步之補做須於每一步之前看 `isOver()`，補做滿時限後名額已讓出，不得再送出任何動作。
 *
 * @param {Function} fun `(step) => Promise`；`step.isLate()` 於到期後為 true，`step.setRelease(f)` 登記補做 `f(isOver)`，給 null 即取消
 * @param {Object} cfg
 * @param {Integer} cfg.ms 時限（毫秒）
 * @param {String} cfg.label 到期之錯誤文字 `<label> timeout[<ms>ms]` 之名稱
 * @param {Integer} cfg.msRelease 補做之時限（毫秒）
 * @returns {Promise} fun 之結果；到期者以 code 為 TIMEOUT 之錯誤拒絕
 */
export default async function runLimited(fun, { ms, label, msRelease }) {
    let isLate = false
    let release = null
    const step = {
        isLate: () => isLate,
        setRelease: (f) => {
            release = f
        },
    }
    try {
        return await pmTimeout(Promise.resolve().then(() => fun(step)), ms, { label })
    }
    catch (err) {
        isLate = true
        if (release) {
            let isOver = false
            // 補做自己之失敗或逾時不影響回覆：對外仍為原本之失敗
            await pmTimeout(Promise.resolve().then(() => release(() => isOver)), msRelease, { label }).catch(() => {})
            isOver = true
        }
        throw err
    }
}
