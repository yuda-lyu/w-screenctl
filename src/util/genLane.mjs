import genErr from 'wsemi/src/genErr.mjs'


/**
 * 建立一條名額：限制同時執行數；等候者先到先執行，有等候數上限與等候時限，請求端離開即讓出位置，停止後不再開始
 *
 * 不以 wsemi 之 pmQueue、pmKeyMutex 組成：兩者不能限制等候數，也不能移除已離開之等候者。
 * 沒有輪到執行者以帶 code 之錯誤拒絕：`E_LANE_BUSY`（等候數已滿）、`E_LANE_TIMEOUT`（等候逾時）、`E_LANE_LEFT`（請求端已離開）、`E_LANE_STOP`（已停止）
 *
 * @param {Object} cfg
 * @param {Integer} cfg.maxConcurrent 同時執行數
 * @param {Integer} cfg.maxQueue 等候數，0 為不等候
 * @param {Integer} cfg.queueTimeoutMs 等候開始執行之最長毫秒數
 * @returns {{run: Function, stop: Function, open: Function}} `run(request, fun)` 回傳 fun 之結果；`stop()` 拒絕等候者與其後之請求，執行中者不受影響；`open()` 於伺服器再次啟動時重新開放
 */
export default function genLane({ maxConcurrent, maxQueue, queueTimeoutMs }) {
    let nRun = 0
    let isStopped = false
    const waits = new Set() // 等候中之工作，Set 依加入順序列舉

    // 等候者離開；已開始或已離開者不處理
    const leave = (job, code, msg) => {
        if (!waits.delete(job)) return
        clearTimeout(job.timer)
        job.reject(genErr(code, msg))
    }

    const start = async (job) => {
        nRun += 1
        try {
            job.resolve(await job.fun())
        }
        catch (err) {
            job.reject(err)
        }
        finally {
            nRun -= 1
            next()
        }
    }

    const next = () => {
        if (waits.size === 0) return
        const [job] = waits
        waits.delete(job)
        clearTimeout(job.timer)
        start(job)
    }

    const run = (request, fun) => new Promise((resolve, reject) => {
        if (isStopped) {
            reject(genErr('E_LANE_STOP', 'the server is stopping'))
            return
        }
        if (!request.active()) {
            reject(genErr('E_LANE_LEFT', 'the caller left before the operation started'))
            return
        }
        const job = { fun, resolve, reject, timer: null }
        if (nRun < maxConcurrent) { // 有名額即沒有等候者：名額一讓出就由等候者接手
            start(job)
            return
        }
        if (waits.size >= maxQueue) {
            reject(genErr('E_LANE_BUSY', 'too many operations are waiting'))
            return
        }
        waits.add(job)
        job.timer = setTimeout(() => leave(job, 'E_LANE_TIMEOUT', 'the operation did not start in time'), queueTimeoutMs)
        request.raw.res.once('close', () => leave(job, 'E_LANE_LEFT', 'the caller left before the operation started'))
    })

    const stop = () => {
        isStopped = true
        for (const job of [...waits]) leave(job, 'E_LANE_STOP', 'the server is stopping')
    }

    const open = () => {
        isStopped = false
    }

    return { run, stop, open }
}
