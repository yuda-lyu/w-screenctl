import http from 'http'
import { WebSocketServer } from 'ws'
import { PROTOCOL, PATH, LIMITS, CLOSE, readMessage } from './plugin/core/protocol.js'
import { genNonce, genProof, checkProof } from './plugin/core/pairing.js'


// 外掛之連線端點：與 HTTP 同一埠之 `/plugin`。只負責接受連線、互證配對碼、保活；授權與指令見 pluginManager.mjs。
// 協定之全部訊息見 plugin/core/protocol.js（帳本 PLG-01～PLG-04）。


const ORIGINS = ['chrome-extension://', 'moz-extension://']
const MS_CLOSE = 1000 // 送出關閉後等對方回應之時間，逾時即斷線

const isPluginUpgrade = (req) => req.method === 'GET' && req.url === PATH && /^websocket$/i.test(req.headers.upgrade || '')

// 某標頭實際出現之各值：Node 合併標頭時，重複之 host 只留第一個
const getRaw = (req, name) => req.rawHeaders.filter((v, i) => i % 2 === 1 && req.rawHeaders[i - 1].toLowerCase() === name)

// 外掛之來源：恰一個，且為瀏覽器外掛。這是本端點特有之來源種類，與 allowedOrigins（網頁之白名單）無關
function isPluginOrigin(req) {
    const origins = getRaw(req, 'origin')
    return origins.length === 1 && ORIGINS.some((v) => origins[0].startsWith(v))
}

// 不升級而直接以 HTTP 回覆
function refuse(socket, status, payload) {
    const body = Buffer.from(payload)
    socket.once('finish', () => socket.destroy()) // 對方不關閉者不留著
    socket.end(Buffer.concat([
        Buffer.from(`HTTP/1.1 ${status} ${http.STATUS_CODES[status]}\r\nContent-Type: application/json; charset=utf-8\r\nContent-Length: ${body.length}\r\nConnection: close\r\n\r\n`),
        body,
    ]))
}

const toBody = (code, error, retry = 'never') => JSON.stringify({ ok: false, error, code, retry })

/**
 * 建立外掛之連線端點
 *
 * @param {Object} opt
 * @param {String} opt.token 配對碼
 * @param {Function} opt.record `(event, { ip, ok, code }) => {}` 操作紀錄：只有種類、來源位址與代碼
 * @param {Object} [opt.limits=LIMITS] 測試用
 * @returns {{listener: Object, attach: Function, route: Object, peers: Function, on: Function, stop: Function}}
 * `listener` 交給 Hapi 之 listener；`attach(server)` 登記升級之處理；`peers()` 為配對完成者，先到者在前；
 * `on({ onMessage, onClose, onStop })` 登記接手者；`stop()` 先通知接手者，再關閉全部連線
 */
export default function createPluginLink({ token, record, limits = LIMITS }) {
    const wss = new WebSocketServer({ noServer: true, maxPayload: limits.bytesMessage, perMessageDeflate: false, clientTracking: false })
    const sockets = new Set() // 全部連線，含未完成配對者
    const peers = new Set() // 配對完成者
    let nUnpaired = 0
    let hooks = { onMessage: () => {}, onClose: () => {}, onStop: () => {} }

    // 只攔本端點之 WebSocket 升級：其他帶升級標頭之請求（如 h2c）照一般請求處理
    const listener = http.createServer({ shouldUpgradeCallback: isPluginUpgrade })

    const shut = (ws, code) => {
        ws.close(code)
        setTimeout(() => ws.terminate(), MS_CLOSE).unref()
    }

    // ── 配對完成後 ───────────────────────────────────────

    const open = (ws, ip, info) => {
        const peer = {
            ip,
            info,
            send: (msg) => ws.send(JSON.stringify(msg), () => {}), // 送不出者，其後必有 close 事件
            close: (code) => shut(ws, code),
        }
        let nMissed = 0
        const timer = setInterval(() => {
            if (nMissed >= limits.missPing) return ws.terminate()
            nMissed += 1
            peer.send({ type: 'ping' })
        }, limits.msPing)
        peers.add(peer)
        ws.on('close', () => {
            clearInterval(timer)
            peers.delete(peer)
            hooks.onClose(peer)
        })
        peer.receive = (msg) => {
            if (msg.type === 'pong') nMissed = 0
            else if (msg.type === 'setting') info.evaluate = msg.evaluate
            else hooks.onMessage(peer, msg)
        }
        return peer
    }

    // ── 配對 ─────────────────────────────────────────────

    const pair = (ws, socket, ip, release) => {
        const nonce = genNonce()
        let noncePlugin = ''
        let step = 'hello' // 正在等哪一則；驗算期間為 busy，完成後為 on，失敗後為 off
        let peer = null
        let nBytes = 0

        const finish = () => {
            clearTimeout(timer)
            socket.off('data', count)
            release()
        }
        const fail = (code, closeCode) => {
            if (step === 'off' || step === 'on') return
            step = 'off'
            finish()
            record('pair', { ip, ok: false, code })
            if (closeCode === undefined) ws.terminate()
            else shut(ws, closeCode)
        }
        // 以收到之位元組累計，而不是以訊息計：分段送出之大訊息在組成之前即斷線
        const count = (chunk) => {
            nBytes += chunk.length
            if (nBytes > limits.bytesUnpaired) fail('TOO_LARGE')
        }
        const timer = setTimeout(() => fail('TIMEOUT', CLOSE.TIMEOUT), limits.msPair)
        socket.prependListener('data', count) // 先於 ws 之解析；隨升級請求一起送到之部分亦由此收到

        const STEPS = {
            hello: async (msg) => {
                if (msg.protocol !== PROTOCOL) return fail('PROTOCOL', CLOSE.PROTOCOL)
                noncePlugin = msg.nonce
                const mac = await genProof(token, 'server', noncePlugin, nonce)
                if (step !== 'busy') return
                step = 'prove'
                ws.send(JSON.stringify({ type: 'welcome', protocol: PROTOCOL, nonce, mac }))
            },
            prove: async (msg) => {
                const isOk = await checkProof(token, 'plugin', noncePlugin, nonce, msg.mac)
                if (step !== 'busy') return
                if (isOk !== true) return fail('PAIRING', CLOSE.PAIRING)
                step = 'on'
                finish()
                record('pair', { ip, ok: true })
                peer = open(ws, ip, { ...msg.info })
                peer.send({ type: 'ready' })
            },
        }

        ws.on('message', (data, isBinary) => {
            const msg = isBinary ? null : readMessage(data.toString('utf8'), 'plugin')
            if (step === 'on') {
                if (msg) peer.receive(msg)
                else shut(ws, CLOSE.BAD_MESSAGE)
                return
            }
            if (!msg || msg.type !== step) return fail('BAD_MESSAGE', CLOSE.BAD_MESSAGE)
            step = 'busy' // 驗算期間收到之訊息一律不合
            STEPS[msg.type](msg).catch(() => fail('BAD_MESSAGE', CLOSE.BAD_MESSAGE))
        })
        // 外掛驗不過本伺服器之證明時由外掛關閉，代碼由外掛所給；其餘為未完成即離開
        ws.on('close', (code) => fail(code === CLOSE.PAIRING ? 'PAIRING' : 'LEFT'))
    }

    // ── 升級 ─────────────────────────────────────────────

    const upgrade = async (server, req, socket, head) => {
        const ip = socket.remoteAddress
        if (!isPluginOrigin(req)) {
            record('upgrade', { ip, ok: false, code: 'FORBIDDEN_ORIGIN' })
            return refuse(socket, 403, toBody('FORBIDDEN_ORIGIN', 'forbidden: only the browser extension may connect here'))
        }
        if (nUnpaired >= limits.maxUnpaired) {
            record('upgrade', { ip, ok: false, code: 'BUSY' })
            return refuse(socket, 503, toBody('BUSY', 'too many connections are waiting to be paired', 'after_1s'))
        }
        nUnpaired += 1 // 下方為非同步，先占名額
        let isHeld = true
        const release = () => {
            if (isHeld) nUnpaired -= 1
            isHeld = false
        }
        socket.once('close', release) // 含未完成升級即離開、升級標頭不合（由 ws 自行回覆 400）者
        let res
        try {
            // Host 由既有關卡判定：以原本之 Host 走一次同路徑之路由，重複或沒有者合成不合格式之值。拒絕亦由既有機制記入操作紀錄
            res = await server.inject({ method: 'GET', url: PATH, headers: { host: getRaw(req, 'host').join(', ') }, remoteAddress: ip, app: { isUpgrade: true } })
        }
        catch {
            res = { statusCode: 500, payload: toBody('UNKNOWN', 'the operation failed') }
        }
        if (res.statusCode !== 204) return refuse(socket, res.statusCode, res.payload)
        wss.handleUpgrade(req, socket, head, (ws) => {
            sockets.add(ws)
            ws.on('error', () => {}) // 訊息過大、格式不合：ws 自行關閉，其後必有 close 事件
            ws.on('close', () => sockets.delete(ws))
            pair(ws, socket, ip, release)
        })
    }

    const attach = (server) => {
        listener.on('upgrade', (req, socket, head) => {
            socket.on('error', () => socket.destroy())
            // Node 沒有 shouldUpgradeCallback 之版本會把全部升級請求送到此處
            if (!isPluginUpgrade(req)) return refuse(socket, 404, toBody('NOT_FOUND', 'not found'))
            upgrade(server, req, socket, head).catch(() => socket.destroy())
        })
    }

    return {
        listener,
        attach,
        peers: () => [...peers],
        on: (v) => {
            hooks = { ...hooks, ...v }
        },
        stop: () => {
            hooks.onStop()
            for (const ws of sockets) shut(ws, CLOSE.STOPPING)
        },
    }
}
