'use strict'
// 假外部程式之模擬器(僅供測試使用)。
// 由 fakeBin.mjs 把 node 執行檔複製成 xdotool／import／free 等檔名，並以 NODE_OPTIONS=--require 載入本檔:
// 執行檔名不是 node 時，記錄呼叫、依設定休眠後以指定離開碼結束(在主程式載入之前同步結束)，
// 不碰任何輸入裝置、不碰螢幕，也不會執行真實之 xdotool。執行檔名是 node 者(其他子行程)原樣放行。
const fs = require('fs')
const path = require('path')

const base = path.basename(process.execPath).toLowerCase().replace(/\.exe$/, '')
const cfgFile = process.env.FAKE_BIN_CFG

if (base !== 'node' && cfgFile) {
    // node 把 argv[1] 解析成絕對路徑(子命令名被當成主程式檔名)，取其檔名即子命令
    const sub = path.basename(process.argv[1] || '')
    const rest = process.argv.slice(2)
    let cfg = {}
    try {
        cfg = JSON.parse(fs.readFileSync(cfgFile, 'utf8'))
    }
    catch {}

    if (cfg.log) {
        try {
            fs.appendFileSync(cfg.log, JSON.stringify({ bin: base, sub, args: rest, display: process.env.DISPLAY || null }) + '\n')
        }
        catch {}
    }

    const sleep = (ms) => {
        if (ms > 0) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
    }

    // type：依字數休眠(模擬 xdotool type 之逐鍵延遲)
    if (sub === 'type' && Number(cfg.msPerChar) > 0) {
        const text = rest.length > 0 ? String(rest[rest.length - 1]) : ''
        sleep(text.length * Number(cfg.msPerChar))
    }
    // 永不結束(等候端之逾時樹殺)
    if (cfg.hang === true) sleep(10 * 60 * 1000)

    if (cfg.stdout) process.stdout.write(String(cfg.stdout))
    const code = Number.isInteger(cfg.exitCode) ? cfg.exitCode : 0
    if (code !== 0) {
        // 模擬外部程式把收到之參數寫進錯誤輸出(真實工具常有此行為)；本套件不得把它帶進對外之錯誤
        process.stderr.write(`fake ${base}: failed: ${[sub, ...rest].join(' ')}\n`)
    }
    process.exit(code)
}
