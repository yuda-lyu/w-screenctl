import { LIMITS, CLOSE, FAILS, isToken, toServerOrigin } from './protocol.js'
import connectServer, { genFail } from './link.js'
import runCommand, { releaseAll } from './commands.js'


const DEFAULT_SERVER = 'http://127.0.0.1:7000'

// 一次控制：一個分頁與其授權代號
const genControl = (driver, tabId, isOpened) => ({
    id: '',
    driver,
    tabId,
    isOpened, // 是否由伺服器之 replace 開出；只有這種分頁才可由伺服器關閉
    isOver: false,
    lost: '', // 殼所通知之失去原因
    stamp: 0, // 中斷時加 1，使進行中之輸入停止
    queue: Promise.resolve(), // 輸入依序執行
    keys: new Map(), // 按住中之鍵
    buttons: new Set(),
    x: 0,
    y: 0,
})

// 至多等 ms 毫秒；不拋錯
const waitFor = (p, ms) => Promise.race([p.catch(() => {}), new Promise((resolve) => setTimeout(resolve, ms))])

/**
 * 外掛之狀態：設定、連線、授權、受控分頁
 *
 * 一次只有一個受控分頁。授權由使用者按下允許（allow）產生，代號由伺服器給；中斷後以原代號續行（resume），伺服器不認得即結束。
 * 改變控制之操作（允許、停止、續行、replace、close）依序執行。
 *
 * @param {Object} opt
 * @param {Function} opt.createDriver 產生一個殼，見各殼之 driver.js
 * @param {Object} opt.local 長期儲存（`get(keys)`、`set(obj)`）：位址、配對碼、是否允許執行程式碼
 * @param {Object} opt.session 瀏覽器關閉即消失之儲存（另有 `remove(keys)`）：授權
 * @param {Function} opt.keepAlive 收到 ping 時呼叫一次，使背景程式不被瀏覽器收掉
 * @param {Function} [opt.onChange] `(view) => {}` 狀態改變
 * @param {Function} [opt.connect] 測試用
 * @param {Object} [opt.limits=LIMITS] 測試用
 * @returns {{allow: Function, stop: Function, restore: Function, save: Function, view: Function}}
 */
export default function createControl({ createDriver, local, session, keepAlive, onChange = () => {}, connect = connectServer, limits = LIMITS }) {
    let cur = null
    let link = null
    let error = ''
    let isBusy = false // 正在允許
    let isEvaluate = false
    let msLostAt = 0 // 中斷之時刻；續行成功或重新允許後為 0
    let timer = null
    let reply = null // 正在等伺服器對 grant 或 resume 之答覆
    let chain = Promise.resolve()

    const enqueue = (fn) => {
        const p = chain.then(fn)
        chain = p.catch(() => {})
        return p
    }

    const getPhase = () => {
        if (isBusy) return 'connecting'
        if (!cur) return 'idle'
        return msLostAt === 0 ? 'on' : 'lost'
    }
    const changed = () => onChange({ phase: getPhase(), error })

    // ── 設定 ─────────────────────────────────────────────

    const loadSettings = async () => {
        const { server = DEFAULT_SERVER, token = '', evaluate = false, pairedWith = '' } = await local.get(['server', 'token', 'evaluate', 'pairedWith'])
        isEvaluate = evaluate === true
        return { server, token, pairedWith }
    }

    const save = async ({ server, token, evaluate }) => {
        const r = {}
        if (server !== undefined) {
            r.server = toServerOrigin(server)
            if (r.server === '') throw genFail('server')
        }
        if (token !== undefined) {
            if (!isToken(token)) throw genFail('token')
            r.token = token
            r.pairedWith = ''
        }
        if (evaluate !== undefined) {
            r.evaluate = evaluate === true
            isEvaluate = r.evaluate
            if (link) link.send({ type: 'setting', evaluate: isEvaluate })
        }
        await local.set(r)
    }

    // ── 授權之保存：背景程式被收掉後再起，由此續行 ─────────

    const keep = () => (cur ? session.set({ control: { id: cur.id, tabId: cur.tabId, isOpened: cur.isOpened, msLostAt } }) : session.remove('control'))

    // ── 連線 ─────────────────────────────────────────────

    const closeLink = () => {
        const l = link
        link = null
        if (l) l.close(CLOSE.DONE)
    }

    const openLink = async () => {
        const { server, token, pairedWith } = await loadSettings()
        if (!isToken(token)) throw genFail('token')
        const { browser, version, platform, input } = await createDriver().info()
        let self = null
        try {
            self = await connect({
                server,
                token,
                info: { browser, version, platform, input, evaluate: isEvaluate },
                onMessage: (msg) => onMessage(self, msg),
                onClose: () => onLinkClose(self),
                limits,
            })
        }
        catch (err) {
            // 對方之證明不符：曾與此位址配對成功者，是對方換了；不曾者，是配對碼填錯
            if (err.code === 'proof') throw genFail(pairedWith === server ? 'peer' : 'pairing')
            throw err
        }
        link = self
        if (pairedWith !== server) await local.set({ pairedWith: server })
    }

    const onLinkClose = (l) => {
        if (!l || link !== l) return
        link = null
        if (reply) reply(null)
        if (!cur) return
        cur.stamp += 1
        msLostAt = Date.now()
        releaseAll(cur) // 中斷期間伺服器無法要求放開
        keep()
        changed()
        retryLater(limits.msRetry)
    }

    // 送出 grant 或 resume 並等答覆：granted 或 refused 訊息；中斷或逾時者為 null
    const ask = (msg) => new Promise((resolve) => {
        const t = setTimeout(() => reply(null), limits.msPair)
        reply = (r) => {
            clearTimeout(t)
            reply = null
            resolve(r)
        }
        link.send(msg)
    })

    // ── 控制之開始與結束 ─────────────────────────────────

    const attach = async (tabId, isOpened) => {
        const c = genControl(createDriver(), tabId, isOpened)
        c.driver.onUrl((url) => {
            if (cur === c && link) link.send({ type: 'url', grant: c.id, url: url.slice(0, limits.charsUrl) })
        })
        // 已崩潰或沒有回應之分頁，附掛不會完成也不會失敗：須有時限，否則其後之允許與停止都排在它之後
        let t = null
        const failed = new Promise((resolve, reject) => {
            t = setTimeout(reject, limits.msPair, genFail('page'))
            c.driver.onLost((reason) => {
                c.lost = reason
                if (cur === c) end(reason, true)
                else reject(genFail('page'))
            })
        })
        try {
            await Promise.race([c.driver.attach(tabId), failed])
        }
        catch (err) {
            await c.driver.detach()
            throw err
        }
        finally {
            clearTimeout(t)
        }
        return c
    }

    // 先使其後之事件不再送出，等執行中之一個做完，放開按住者，才解除
    const detach = async (c, isClose = false) => {
        c.isOver = true
        await waitFor(c.queue, 1000)
        await waitFor(releaseAll(c), 2000)
        await c.driver.detach()
        if (isClose && c.isOpened) await c.driver.closeTab(c.tabId)
    }

    // 結束目前之控制。code 為彈出頁所示之原因；isTell 為是否告知伺服器
    const end = async (code, isTell = false) => {
        const c = cur
        if (!c) return
        cur = null
        error = code
        clearTimeout(timer)
        if (isTell && link) link.send({ type: 'end', grant: c.id, reason: code })
        if (!isBusy) closeLink()
        await keep()
        changed()
        await detach(c)
    }

    // ── 收到之訊息 ───────────────────────────────────────

    const onMessage = (l, msg) => {
        if (msg.type === 'ping') {
            Promise.resolve().then(keepAlive).catch(() => {}).then(() => l.send({ type: 'pong' }))
        }
        else if (msg.type === 'granted' || msg.type === 'refused') {
            if (reply) reply(msg)
        }
        else if (msg.type === 'end') {
            if (cur && cur.id === msg.grant) end(msg.reason)
        }
        else if (msg.type === 'cmd') {
            onCommand(l, msg)
        }
    }

    const onCommand = async (l, msg) => {
        const c = cur
        const { id, op } = msg
        const until = performance.now() + msg.ms
        const stamp = c ? c.stamp : 0
        const isLive = () => {
            if (c.isOver || c.stamp !== stamp) throw genFail('NO_GRANT')
            if (performance.now() >= until) throw genFail('TIMEOUT')
        }
        let t = null
        let r
        try {
            if (!c || c.id !== msg.grant) throw genFail('NO_GRANT')
            const late = new Promise((resolve, reject) => {
                t = setTimeout(() => reject(genFail('TIMEOUT')), msg.ms)
            })
            const run = Object.hasOwn(CHANGES, op) ? enqueue(() => CHANGES[op](c, msg, isLive)) : runCommand(c, msg, { isLive, isEvaluate: () => isEvaluate })
            const value = await Promise.race([run, late])
            r = { type: 'result', id, isOk: true, value }
            if (isTooLarge(r)) throw genFail('TOO_LARGE')
        }
        catch (err) {
            r = { type: 'result', id, isOk: false, ...toFail(err) }
        }
        clearTimeout(t)
        l.send(r)
        if (!cur && !isBusy && link === l) closeLink()
    }

    const isTooLarge = (r) => {
        const s = JSON.stringify(r)
        return s.length * 3 > limits.bytesResult && new TextEncoder().encode(s).length > limits.bytesResult // 一個字元至多 3 個位元組
    }

    // 改變控制本身之指令
    const CHANGES = {

        // 於背景另開一頁，附掛成功後才換過去；失敗即關掉新分頁，原分頁維持受控
        replace: async (c, { args }, isLive) => {
            isLive()
            const tabId = await c.driver.openTab()
            let n
            try {
                n = await attach(tabId, true)
                n.id = args.next
                isLive() // 到期者伺服器已不等，不可換過去
                if (n.lost) throw genFail('FAILED')
            }
            catch (err) {
                if (n) await n.driver.detach()
                await c.driver.closeTab(tabId)
                throw err
            }
            cur = n
            enqueue(() => detach(c, true)) // 已換過去：原分頁之解除不占本指令之時限
            await keep()
            return { url: (await n.driver.info()).url }
        },

        close: async (c, msg, isLive) => {
            isLive()
            cur = null
            error = 'released'
            await keep()
            changed()
            await detach(c, true)
            return {}
        },

    }

    // ── 使用者之操作 ─────────────────────────────────────

    const allow = (tabId) => enqueue(async () => {
        if (cur && cur.tabId === tabId && link) return
        isBusy = true
        error = ''
        changed()
        let c = null
        try {
            if (cur && cur.tabId === tabId) await end('') // 同一分頁於中斷期間重新允許：先解除再附掛
            if (!link) await openLink()
            try {
                c = await attach(tabId, false)
            }
            catch {
                throw genFail('page')
            }
            const { url } = await c.driver.info()
            const r = await ask({ type: 'grant', url: url.slice(0, limits.charsUrl) })
            if (!r || r.type !== 'granted') throw genFail('connect')
            if (cur) await end('') // 前一個受控分頁；伺服器已告知者於此時已結束
            c.id = r.grant
            cur = c
            msLostAt = 0
            error = ''
            await keep()
            if (c.lost) await end(c.lost, true) // 等候授權期間即已失去
        }
        catch (err) {
            if (c) await detach(c)
            error = err.code || 'page'
        }
        isBusy = false
        if (!cur) closeLink()
        else if (link && msLostAt !== 0) { // 中斷期間改允許另一個分頁而失敗：這條連線沒有續行原控制，重新連線續行
            closeLink()
            retryLater(0)
        }
        changed()
    })

    const stop = () => enqueue(() => end('stopped', true))

    // ── 中斷後續行 ───────────────────────────────────────

    const retryLater = (ms) => {
        clearTimeout(timer)
        timer = setTimeout(() => enqueue(retry), ms)
    }

    const retry = async () => {
        if (!cur || link) return
        if (Date.now() - msLostAt >= limits.msLost) return end('lost')
        try {
            await openLink()
        }
        catch {
            return retryLater(limits.msRetry)
        }
        const c = cur
        const { url } = await c.driver.info()
        const r = await ask({ type: 'resume', grant: c.id, url: url.slice(0, limits.charsUrl) })
        if (cur !== c) return
        if (!r) { // 等候答覆期間又中斷，或伺服器沒有答覆
            closeLink()
            return retryLater(limits.msRetry)
        }
        if (r.type !== 'granted') return end('refused')
        msLostAt = 0
        await keep()
        changed()
    }

    // 背景程式啟動時呼叫一次：有先前之授權者重新附掛並續行
    const restore = () => enqueue(async () => {
        await loadSettings()
        const { control } = await session.get('control')
        if (!control || cur) return
        try {
            cur = await attach(control.tabId, control.isOpened)
            cur.id = control.id
        }
        catch {
            error = 'closed'
            await keep()
            return changed()
        }
        msLostAt = control.msLostAt || Date.now()
        changed()
        await retry()
    })

    // 供彈出頁顯示；配對碼只告知有沒有，不交出內容
    const view = async () => {
        const { server, token } = await loadSettings()
        const title = cur ? await cur.driver.info().then((r) => r.title, () => '') : ''
        return { phase: getPhase(), error, tabId: cur ? cur.tabId : null, title, server, hasToken: token !== '', evaluate: isEvaluate }
    }

    return { allow, stop, restore, save, view }
}

// 失敗 → 結果訊息之欄位；沒有代碼者（瀏覽器自己之錯誤）為 FAILED，不附原文
function toFail(err) {
    const { code, text } = err || {}
    const isOwn = FAILS.includes(code)
    return { code: isOwn ? code : 'FAILED', ...(isOwn && typeof text === 'string' ? { text: text.slice(0, LIMITS.charsError) } : {}) }
}
