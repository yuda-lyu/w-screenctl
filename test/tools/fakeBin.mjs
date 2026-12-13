// 測試輔助：假外部程式(xdotool、import、free 等)
// 作法:把 node 執行檔複製成指定檔名(Windows 為 .exe)放在測試專用夾之 bin/，PATH 前置該夾，
// 並以 NODE_OPTIONS=--require=fakeBinPreload.cjs 使該執行檔改為「記錄呼叫後依設定結束」之模擬器。
// 安全性:模擬器不碰輸入裝置與螢幕；PATH 前置使真實 xdotool(若本機有)不會被呼叫，呼叫紀錄(calls)為證。
// 套用範圍:只改本行程之 process.env(PATH、NODE_OPTIONS、FAKE_BIN_CFG)，restore() 還原；mocha 平行時各 worker 各自一份。
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const fdTools = path.dirname(fileURLToPath(import.meta.url))
// NODE_OPTIONS 之解析：反斜線在未加引號處不是跳脫字元但為求穩一律改正斜線；含空白者以雙引號包起
const preloadPath = path.join(fdTools, 'fakeBinPreload.cjs').replaceAll('\\', '/')
const PRELOAD = /\s/.test(preloadPath) ? `"${preloadPath}"` : preloadPath

/**
 * @param {String} dir 測試專用夾(絕對路徑，通常為 test/_tmp/<案名>)，會建立 bin/、cfg.json、calls.jsonl
 * @param {Array<String>} [names=['xdotool']] 要假冒之程式名
 * @returns {{ calls: Function, setCfg: Function, binDir: String, restore: Function }}
 */
export function installFakeBin(dir, names = ['xdotool']) {
    const binDir = path.join(dir, 'bin')
    fs.mkdirSync(binDir, { recursive: true })
    const ext = process.platform === 'win32' ? '.exe' : ''
    for (const n of names) {
        const dst = path.join(binDir, n + ext)
        fs.copyFileSync(process.execPath, dst)
        if (process.platform !== 'win32') fs.chmodSync(dst, 0o755)
    }
    const cfgFile = path.join(dir, 'cfg.json')
    const logFile = path.join(dir, 'calls.jsonl')
    fs.writeFileSync(logFile, '')
    const setCfg = (o = {}) => fs.writeFileSync(cfgFile, JSON.stringify({ log: logFile, ...o }))
    setCfg({})

    // Windows 之環境變數名稱不分大小寫(PATH／Path)，process.env 之存取亦然
    const saved = { PATH: process.env.PATH, NODE_OPTIONS: process.env.NODE_OPTIONS, FAKE_BIN_CFG: process.env.FAKE_BIN_CFG }
    process.env.PATH = `${binDir}${path.delimiter}${process.env.PATH || ''}`
    process.env.FAKE_BIN_CFG = cfgFile
    process.env.NODE_OPTIONS = `${saved.NODE_OPTIONS ? saved.NODE_OPTIONS + ' ' : ''}--require=${PRELOAD}`

    return {
        binDir,
        setCfg,
        calls() {
            const s = fs.readFileSync(logFile, 'utf8')
            return s.split('\n').filter((x) => x !== '').map((x) => JSON.parse(x))
        },
        restore() {
            for (const [k, v] of Object.entries(saved)) {
                if (v === undefined) delete process.env[k]
                else process.env[k] = v
            }
        },
    }
}
