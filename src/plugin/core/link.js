import { PROTOCOL, PATH, LIMITS, CLOSE, readMessage } from './protocol.js'
import { genNonce, genProof, checkProof } from './pairing.js'


/**
 * 帶代碼之失敗；代碼見彈出頁之說明文字（`error_<代碼>`）或 protocol.js 之 FAILS
 *
 * @param {String} code 代碼
 * @param {String} [text] 附帶之文字
 * @returns {Error}
 */
export function genFail(code, text) {
    return Object.assign(new Error(code), { code, text })
}

// 關閉代碼 → 失敗代碼；其餘（含連不上、非本協定之對象所為之關閉）為 connect
const CODE_OF_CLOSE = {
    [CLOSE.PROTOCOL]: 'protocol',
    [CLOSE.PAIRING]: 'proof',
}

const toUrl = (server) => server.replace(/^http/, 'ws') + PATH

/**
 * 連到伺服器並完成配對；伺服器證明持有同一配對碼之前，只送出協定版本與亂數，不送任何其他內容
 *
 * @param {Object} opt
 * @param {String} opt.server 伺服器位址，如 `http://127.0.0.1:7000`
 * @param {String} opt.token 配對碼
 * @param {Object} opt.info 外掛之說明，見 protocol.js 之 INFO；配對完成才送出
 * @param {Function} opt.onMessage `(msg) => {}` 配對完成後收到之訊息，已檢查
 * @param {Function} opt.onClose `() => {}` 配對完成後連線結束
 * @param {Function} [opt.WebSocket] 測試用
 * @param {Object} [opt.limits=LIMITS] 測試用
 * @returns {Promise<{send: Function, close: Function}>} 失敗者以 code 為 `connect`（連不上）、`protocol`（協定版本不符）、`proof`（對方之證明不符）、`peer`（對方不是本服務）之錯誤拒絕
 */
export default function connectServer({ server, token, info, onMessage, onClose, WebSocket = globalThis.WebSocket, limits = LIMITS }) {
    return new Promise((resolve, reject) => {
        const ws = new WebSocket(toUrl(server))
        const nonce = genNonce()
        let step = 'welcome' // 正在等哪一則；完成後為 on，結束後為 off
        let timer = null

        const send = (msg) => {
            if (ws.readyState === 1) ws.send(JSON.stringify(msg))
        }

        // 只生效一次：配對完成前為失敗，完成後為連線結束
        const end = (code, closeCode) => {
            if (step === 'off') return
            const isOn = step === 'on'
            step = 'off'
            clearTimeout(timer)
            try {
                ws.close(closeCode)
            }
            catch {}
            if (isOn) onClose()
            else reject(genFail(code))
        }

        const expect = (ms, code) => {
            clearTimeout(timer)
            timer = setTimeout(() => end(code, CLOSE.TIMEOUT), ms)
        }

        const onWelcome = async (msg) => {
            if (msg.protocol !== PROTOCOL) return end('protocol', CLOSE.PROTOCOL)
            step = 'busy' // 驗算期間收到之訊息一律不合
            if (!await checkProof(token, 'server', nonce, msg.nonce, msg.mac)) return end('proof', CLOSE.PAIRING)
            const mac = await genProof(token, 'plugin', nonce, msg.nonce)
            if (step !== 'busy') return
            step = 'ready'
            send({ type: 'prove', mac, info })
        }

        const onReady = () => {
            step = 'on'
            expect(limits.msSilent)
            resolve({ send, close: (code) => end('', code) })
        }

        ws.onopen = () => send({ type: 'hello', protocol: PROTOCOL, nonce })
        ws.onclose = (ev) => end(CODE_OF_CLOSE[ev.code] || 'connect')
        ws.onerror = () => {} // 其後必有 onclose
        ws.onmessage = (ev) => {
            const msg = readMessage(ev.data, 'server')
            if (step === 'on' && msg) {
                expect(limits.msSilent)
                onMessage(msg)
            }
            else if (msg && msg.type === step) {
                if (step === 'welcome') onWelcome(msg).catch(() => end('peer', CLOSE.BAD_MESSAGE))
                else onReady()
            }
            else {
                end('peer', CLOSE.BAD_MESSAGE)
            }
        }
        expect(limits.msPair, 'connect')
    })
}
