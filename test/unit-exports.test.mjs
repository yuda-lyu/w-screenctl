// 套件匯出形狀(帳本 EXP-01):`require('w-screenctl')` 與 `import WScreenctl from 'w-screenctl'`(README〈程式內呼叫〉)
// 皆須直接得到啟動函式.入口具名匯出與預設匯出並存時,rollup 建出之 UMD 會把函式收在 `.default`,兩種寫法都得到物件
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
import './tools/denyBrowser.mjs'

// 以 package.json 之 main 為對象:即 `require('w-screenctl')` 解析到的檔(本套件無 exports 欄位)
const pkg = JSON.parse(fs.readFileSync('package.json', 'utf8'))
const fpMain = path.resolve(pkg.main)
const require = createRequire(import.meta.url)

describe('套件匯出形狀(EXP-01)', function() {

    it('EXP-01 原始碼入口只有預設匯出(函式),不得另有具名匯出', async () => {
        // spec:套件入口只匯出啟動函式本身;任何具名匯出都會使建出之 UMD 改為 `{ default, … }` 物件
        const m = await import('../src/WScreenctl.mjs')
        assert.deepEqual(Object.keys(m), ['default'])
        assert.equal(typeof m.default, 'function')
        assert.equal(m.default.name, 'WScreenctl')
    })

    it('EXP-01 CommonJS:require 套件主入口直接得到啟動函式', () => {
        // spec:`const WScreenctl = require('w-screenctl')` 可直接呼叫,沒有 `.default`、`.errResponse` 中介層
        const x = require(fpMain)
        assert.equal(typeof x, 'function')
        assert.equal(x.default, undefined)
        assert.equal(x.errResponse, undefined)
    })

    it('EXP-01 ESM:import 套件主入口之預設匯出即啟動函式,且無具名匯出 errResponse', async () => {
        // spec:README〈程式內呼叫〉之 `import WScreenctl from 'w-screenctl'` 後 `await WScreenctl({ … })`
        const m = await import(pathToFileURL(fpMain).href)
        assert.equal(typeof m.default, 'function')
        assert.equal(m.errResponse, undefined)
        assert.equal(m.default, require(fpMain))
    })

})
