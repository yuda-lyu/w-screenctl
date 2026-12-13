// api：server.gracefulShutdown() 之失敗紀錄（SC5／SC-D4；sgud/rule/rulebook.md〈ERR-01〉）
//
// gracefulShutdown 於 chromeManager.shutdown() 與 server.stop() 失敗時各印一行 console.error。
// 修前以 `err.message` 取訊息：字串型 reject 印 `failed: undefined`，null／undefined 之 reject 於 catch 內再拋 TypeError，
// 使關機流程中斷（process.exit 永遠不會被呼叫）。修後以 wsemi getErrorMessage 取訊息：字串印原文，且對任何 reject 值不拋錯。
//
// process.exit 以替身取代（只記錄離開碼、不真的結束測試行程）；server.stop 以替身模擬失敗後還原，再由 harness 真正停掉。
// 同步方式：gracefulShutdown() 回傳之 promise 於呼叫 process.exit 後 resolve，直接 await，不 sleep。埠：8784~8789（>= 8000，固定不隨機）。

import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { makeHarness } from './tools/apiHarness.mjs'

const fdTest = path.dirname(fileURLToPath(import.meta.url))
const fdTmp = path.join(fdTest, '_tmp', 'api-shutdown')
const fdHome = path.join(fdTmp, 'home')

const TOKEN = 'shutdown-token-0123456789abcdef'

function makeChrome(shutdownImpl) {
    return {
        isOpen: () => false,
        snapshot: () => ({ state: 'closed' }),
        withPage: async () => {
            throw new Error('not used')
        },
        open: async () => ({ state: 'closed' }),
        close: async () => ({ closed: false, reason: 'closed' }),
        shutdown: shutdownImpl,
    }
}

const H = makeHarness({ defaults: () => ({ token: TOKEN, auditLog: false }) })

describe('api-shutdown：gracefulShutdown 之失敗紀錄', function() {

    let realExit = null
    let exitCodes = []

    before(() => {
        fs.rmSync(fdTmp, { recursive: true, force: true })
        fs.mkdirSync(fdHome, { recursive: true })
        H.clearEnv()
        H.useFakeHome(fdHome)
    })

    beforeEach(() => {
        exitCodes = []
        realExit = process.exit
        process.exit = (code) => {
            exitCodes.push(code)
        }
    })

    afterEach(async () => {
        process.exit = realExit
        await H.stopAll()
    })

    after(() => {
        H.restoreHome()
        H.restoreEnv()
        fs.rmSync(fdTmp, { recursive: true, force: true })
    })

    // 執行關機並回傳期間之 console 輸出
    async function shutdownWith(srv) {
        const { lines } = await H.captureConsole(() => srv.gracefulShutdown())
        return lines
    }

    // chromeManager.shutdown() 失敗之各種 reject 值 → 對應之紀錄行
    const CHROME_CASES = [
        ['Error', () => new Error('chrome boom'), '[shutdown] chromeManager.shutdown failed: chrome boom'],
        ['字串（修前印 undefined）', () => 'chrome string boom', '[shutdown] chromeManager.shutdown failed: chrome string boom'],
    ]
    let port = 8784
    for (const [label, mk, expected] of CHROME_CASES) {
        const p = port++
        it(`chromeManager.shutdown 以 ${label} reject → 紀錄原訊息，仍繼續停 server 並以 0 結束`, async function() {
            const cm = makeChrome(async () => {
                throw mk()
            })
            const srv = await H.start({ port: p, chromeManager: cm })
            const lines = await shutdownWith(srv)
            assert.ok(lines.includes(expected), `應含「${expected}」，實際：\n${lines.join('\n')}`)
            assert.deepEqual(exitCodes, [0], '應呼叫 process.exit(0) 一次')
        })
    }

    for (const [label, v] of [['null', null], ['undefined', undefined]]) {
        const p = port++
        it(`chromeManager.shutdown 以 ${label} reject → 不使關機流程中斷（修前於 catch 內再拋 TypeError，process.exit 不會被呼叫）`, async function() {
            const cm = makeChrome(async () => {
                throw v
            })
            const srv = await H.start({ port: p, chromeManager: cm })
            const lines = await shutdownWith(srv)
            const l = lines.find((x) => x.startsWith('[shutdown] chromeManager.shutdown failed:'))
            assert.ok(l !== undefined, `應有失敗紀錄行，實際：\n${lines.join('\n')}`)
            assert.ok(!/undefined|null/.test(l), `紀錄不得含 undefined／null 字樣：${l}`)
            assert.deepEqual(exitCodes, [0], '應呼叫 process.exit(0) 一次')
        })
    }

    // server.stop() 失敗：以替身模擬，之後還原由 harness 真正停掉
    for (const [label, mk, expected] of [
        ['Error', () => new Error('stop boom'), '[shutdown] server.stop failed: stop boom'],
        ['字串（修前印 undefined）', () => 'stop string boom', '[shutdown] server.stop failed: stop string boom'],
    ]) {
        const p = port++
        it(`server.stop 以 ${label} reject → 紀錄原訊息並以 0 結束`, async function() {
            const srv = await H.start({ port: p, chromeManager: makeChrome(async () => ({ shutdown: true })) })
            const realStop = srv.stop
            srv.stop = async () => {
                throw mk()
            }
            let lines
            try {
                lines = await shutdownWith(srv)
            }
            finally {
                srv.stop = realStop
            }
            assert.ok(lines.includes(expected), `應含「${expected}」，實際：\n${lines.join('\n')}`)
            assert.deepEqual(exitCodes, [0], '應呼叫 process.exit(0) 一次')
        })
    }
})
