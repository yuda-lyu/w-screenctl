// 配對碼之驗算：伺服器與外掛各自證明持有同一配對碼，配對碼本身不傳送。全部驗算只在本檔（帳本 PLG-03）
//
// 證明為 HMAC-SHA256：以配對碼為鑰，內容為「角色之固定字樣＋外掛之亂數＋伺服器之亂數」。
// 兩端之字樣不同，一端之證明不能拿來當另一端之證明；兩個亂數每次連線重新產生，舊證明不能重用。
// 比對由 crypto.subtle.verify 進行，所需時間不隨相符之長度改變。

const ALG = { name: 'HMAC', hash: 'SHA-256' }
const encode = (s) => new TextEncoder().encode(s)
const toHex = (u8) => Array.from(u8, (b) => b.toString(16).padStart(2, '0')).join('')
const fromHex = (s) => Uint8Array.from(s.match(/../g) || [], (h) => parseInt(h, 16))

const genKey = (token, usage) => crypto.subtle.importKey('raw', encode(token), ALG, false, [usage])
const genData = (role, noncePlugin, nonceServer) => encode(`${role}:${noncePlugin}:${nonceServer}`)

/**
 * 產生一個亂數
 *
 * @returns {String} 64 個小寫十六進位字元
 */
export function genNonce() {
    return toHex(crypto.getRandomValues(new Uint8Array(32)))
}

/**
 * 產生證明
 *
 * @param {String} token 配對碼
 * @param {String} role 自己是哪一端：`'server'` 或 `'plugin'`
 * @param {String} noncePlugin 外掛之亂數
 * @param {String} nonceServer 伺服器之亂數
 * @returns {Promise<String>} 64 個小寫十六進位字元
 */
export async function genProof(token, role, noncePlugin, nonceServer) {
    const key = await genKey(token, 'sign')
    return toHex(new Uint8Array(await crypto.subtle.sign(ALG, key, genData(role, noncePlugin, nonceServer))))
}

/**
 * 檢查對方之證明
 *
 * @param {String} token 配對碼
 * @param {String} role 對方是哪一端
 * @param {String} noncePlugin 外掛之亂數
 * @param {String} nonceServer 伺服器之亂數
 * @param {String} proof 對方所給之證明
 * @returns {Promise<Boolean>}
 */
export async function checkProof(token, role, noncePlugin, nonceServer, proof) {
    const key = await genKey(token, 'verify')
    return crypto.subtle.verify(ALG, key, fromHex(proof), genData(role, noncePlugin, nonceServer))
}
