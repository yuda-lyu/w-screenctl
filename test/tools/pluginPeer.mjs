// 測試輔助：以 Node 之 WebSocket 用戶端扮演瀏覽器外掛之一端，逐則控制所送之訊息
import http from 'node:http'
import WebSocket from 'ws'
import { PROTOCOL } from '../../src/plugin/core/protocol.js'
import { genNonce, genProof, checkProof } from '../../src/plugin/core/pairing.js'

export const ORIGIN = 'chrome-extension://aaaabbbbccccddddeeeeffffgggghhhh'
export const INFO = { browser: 'chrome', version: '140.0.1.2', platform: 'win', input: 'native', evaluate: false }

/**
 * 連上 `/plugin`，不做配對
 *
 * @param {Object} o
 * @param {Integer} o.port
 * @param {String} [o.origin]
 * @param {Object} [o.headers]
 * @returns {Promise<Object>} send（物件轉 JSON，其餘原樣）、next(type)、seen(type)、closed（關閉代碼之 Promise）、ws；連不上者拒絕
 */
export function openPeer({ port, origin = ORIGIN, headers = {} }) {
    return new Promise((resolve, reject) => {
        const ws = new WebSocket(`ws://127.0.0.1:${port}/plugin`, { origin, headers, perMessageDeflate: false })
        const msgs = [] // 收到而尚未取用者
        const waits = []
        const all = []
        const peer = {
            ws,
            all,
            isMute: false, // true 則不回 pong
            closed: new Promise((resolve) => ws.on('close', (code) => resolve(code))),
            send: (msg) => ws.send(typeof msg === 'string' || Buffer.isBuffer(msg) ? msg : JSON.stringify(msg)),
            next: (type) => new Promise((resolve, reject) => {
                const i = msgs.findIndex((m) => m.type === type)
                if (i >= 0) return resolve(msgs.splice(i, 1)[0])
                const t = setTimeout(() => reject(new Error(`no message "${type}" in 8 s; got ${all.map((m) => m.type).join(',')}`)), 8000)
                waits.push({
                    type,
                    done: (m) => {
                        clearTimeout(t)
                        resolve(m)
                    },
                })
            }),
            seen: (type) => all.filter((m) => m.type === type).length,
        }
        ws.on('message', (data) => {
            const m = JSON.parse(data.toString('utf8'))
            all.push(m)
            if (m.type === 'ping') {
                if (!peer.isMute) peer.send({ type: 'pong' })
                return
            }
            const i = waits.findIndex((w) => w.type === m.type)
            if (i >= 0) waits.splice(i, 1)[0].done(m)
            else msgs.push(m)
        })
        ws.on('open', () => resolve(peer))
        ws.on('error', reject)
    })
}

/**
 * 完成配對
 *
 * @param {Object} peer openPeer 之回傳
 * @param {Object} o
 * @param {String} o.token 配對碼
 * @param {Object} [o.info]
 * @returns {Promise<Object>} peer
 */
export async function pairPeer(peer, { token, info = {} }) {
    const nonce = genNonce()
    peer.send({ type: 'hello', protocol: PROTOCOL, nonce })
    const welcome = await peer.next('welcome')
    if (!await checkProof(token, 'server', nonce, welcome.nonce, welcome.mac)) throw new Error('the server failed to prove itself')
    peer.send({ type: 'prove', mac: await genProof(token, 'plugin', nonce, welcome.nonce), info: { ...INFO, ...info } })
    await peer.next('ready')
    return peer
}

// 連上、配對、並以「允許」取得授權；代號存於 peer.grant
export async function allowPeer({ port, token, info, url = 'https://example.com/a', origin }) {
    const peer = await pairPeer(await openPeer({ port, ...(origin ? { origin } : {}) }), { token, info })
    peer.send({ type: 'grant', url })
    peer.grant = (await peer.next('granted')).grant
    return peer
}

/**
 * 以原始之升級請求測被拒者
 *
 * @param {Object} o
 * @param {Integer} o.port
 * @param {String} [o.path='/plugin']
 * @param {Array<String>} o.headers 標頭之名稱與值交錯排列，可重複
 * @param {String} [o.method='GET']
 * @returns {Promise<{status: Integer, json: *, isUpgraded: Boolean}>}
 */
export function askUpgrade({ port, path = '/plugin', headers, method = 'GET' }) {
    return new Promise((resolve, reject) => {
        const req = http.request({ host: '127.0.0.1', port, path, method, headers, setHost: false })
        req.on('upgrade', (res, socket) => {
            socket.destroy()
            resolve({ status: res.statusCode, json: null, isUpgraded: true })
        })
        req.on('response', (res) => {
            const chunks = []
            res.on('data', (c) => chunks.push(c))
            res.on('end', () => {
                let json = null
                try {
                    json = JSON.parse(Buffer.concat(chunks).toString('utf8'))
                }
                catch {}
                resolve({ status: res.statusCode, json, isUpgraded: false })
            })
        })
        req.on('error', reject)
        req.setTimeout(8000, () => req.destroy(new Error('no answer in 8 s')))
        req.end()
    })
}

// 一般之升級標頭；o 之值為陣列者重複送出，null 者不送
export function upgradeHeaders(o = {}) {
    const all = {
        'Host': '127.0.0.1',
        'Connection': 'Upgrade',
        'Upgrade': 'websocket',
        'Sec-WebSocket-Version': '13',
        'Sec-WebSocket-Key': 'dGhlIHNhbXBsZSBub25jZQ==',
        'Origin': ORIGIN,
        ...o,
    }
    return Object.entries(all).flatMap(([k, v]) => (v === null ? [] : [v].flat().flatMap((x) => [k, x])))
}
