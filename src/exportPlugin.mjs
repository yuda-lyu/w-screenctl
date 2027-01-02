import fs from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'
import chkPath from 'wsemi/src/chkPath.mjs'
import { isToken, toServerOrigin } from './plugin/core/protocol.js'
import { errTextMasked } from './util/errText.mjs'


// 瀏覽器名稱 → 殼之資料夾。核心與殼原樣複製到同一層，不壓縮、不打包
const SHELLS = { chrome: 'chromium', edge: 'chromium', firefox: 'firefox' }
const MARK_FILE = 'w-screenctl.json' // 由本函數匯出之標記，列出全部檔案
const MARK_NAME = 'w-screenctl-plugin'
const CONFIG_FILE = 'config.json'

const fdSrc = fileURLToPath(new URL('./plugin/', import.meta.url))
const filePackage = fileURLToPath(new URL('../package.json', import.meta.url))

const genFail = (msg) => Object.assign(new Error(msg), { isOwn: true })
const toLines = (v) => `${JSON.stringify(v, null, 2)}\n`

// 資料夾內之全部檔案，相對路徑以 / 分隔；不是一般檔案與資料夾者（連結等）亦列出，不進入
function listFiles(fd, base = '') {
    return fs.readdirSync(path.join(fd, base), { withFileTypes: true }).flatMap((e) => {
        const name = base ? `${base}/${e.name}` : e.name
        return e.isDirectory() ? listFiles(fd, name) : [name]
    })
}

// 要寫出之全部檔案：相對路徑 → 內容
function readFiles({ browser, server, token }) {
    const shell = typeof browser === 'string' && Object.hasOwn(SHELLS, browser) ? SHELLS[browser] : ''
    if (shell === '') throw genFail('invalid browser: must be one of "chrome", "edge"')
    const fdShell = path.join(fdSrc, shell)
    if (!fs.existsSync(fdShell)) throw genFail(`browser "${browser}" is not available in this version`)

    const files = new Map()
    for (const fd of [path.join(fdSrc, 'core'), fdShell]) {
        for (const name of listFiles(fd)) files.set(name, fs.readFileSync(path.join(fd, name)))
    }

    const { version } = JSON.parse(fs.readFileSync(filePackage, 'utf8'))
    const manifest = JSON.parse(files.get('manifest.json').toString('utf8'))
    files.set('manifest.json', toLines({ ...manifest, version: version.split('-')[0] })) // 瀏覽器只接受以點分隔之數字

    const config = {}
    if (server !== undefined) {
        config.server = toServerOrigin(server)
        if (config.server === '') throw genFail('invalid server: must be an http or https address without path, e.g. http://127.0.0.1:7000')
    }
    if (token !== undefined) {
        if (!isToken(token)) throw genFail('invalid token: must be 16-256 printable ASCII characters without whitespace')
        config.token = token
    }
    if (Object.keys(config).length > 0) files.set(CONFIG_FILE, toLines(config))

    files.set(MARK_FILE, toLines({ name: MARK_NAME, version, files: [...files.keys()] }))
    return files
}

// 資料夾內先前由本函數匯出之檔案；不存在或為空者為空陣列，另有他物者拒絕
function readOld(fd) {
    if (!fs.existsSync(fd)) return []
    if (!fs.statSync(fd).isDirectory()) throw genFail('the target is not a folder')
    const old = listFiles(fd)
    if (old.length === 0 && fs.readdirSync(fd).length === 0) return []
    let mark = null
    try {
        mark = JSON.parse(fs.readFileSync(path.join(fd, MARK_FILE), 'utf8'))
    }
    catch {}
    const isOwn = mark !== null && mark.name === MARK_NAME && Array.isArray(mark.files)
    if (!isOwn || !old.every((name) => name === MARK_FILE || mark.files.includes(name))) {
        throw genFail('the folder contains other files; give a new folder or one exported earlier')
    }
    return old
}

/**
 * 匯出瀏覽器外掛之資料夾，供使用者以瀏覽器之「載入未封裝項目」載入（搭配 WScreenctl 之 `driver: 'plugin'`）
 *
 * 只由原始碼路徑匯入：`import exportPlugin from 'w-screenctl/src/exportPlugin.mjs'`。
 * 資料夾不存在即建立；為先前匯出者即更新；另有其他檔案者拒絕，一個檔案都不寫
 *
 * @param {String} fd 資料夾路徑
 * @param {Object} opt
 * @param {String} opt.browser 瀏覽器：`'chrome'` 或 `'edge'`，兩者內容相同
 * @param {String} [opt.server] 伺服器位址（如 `http://127.0.0.1:7000`），給了則使用者開啟外掛時已填好
 * @param {String} [opt.token] 配對碼，給了則已填好；會寫入該資料夾之 config.json，資料夾須與配對碼同樣保管
 * @returns {Promise<Object>} `{ success: <資料夾絕對路徑> }` 或 `{ error: <原因> }`，不拋錯
 * @example
 *
 * import exportPlugin from 'w-screenctl/src/exportPlugin.mjs'
 * let r = await exportPlugin('./screenctl-plugin', { browser: 'chrome', server: 'http://127.0.0.1:7000' })
 * console.log(r)
 * // => { success: '/path/to/screenctl-plugin' }
 *
 */
export default async function exportPlugin(fd, opt = {}) {
    try {
        const msg = chkPath(fd, 'folder', { nonBlank: true })
        if (msg !== '') return { error: msg }
        const target = path.resolve(fd)
        const files = readFiles(opt ?? {})
        const old = readOld(target)
        for (const name of old) {
            if (!files.has(name)) fs.rmSync(path.join(target, name), { force: true })
        }
        for (const [name, data] of files) {
            const file = path.join(target, name)
            fs.mkdirSync(path.dirname(file), { recursive: true })
            fs.writeFileSync(file, data, name === CONFIG_FILE ? { mode: 0o600 } : {})
        }
        return { success: target }
    }
    catch (err) {
        return { error: err && err.isOwn ? err.message : `cannot export: ${errTextMasked(err)}` }
    }
}
