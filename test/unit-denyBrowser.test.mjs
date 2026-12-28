// unit：測試端之瀏覽器底層替身（test/tools/denyBrowser.mjs；帳本 PW-07）
//
// 案失敗、逾時或提前結束後，仍在跑之流程不得走到真的啟動器。本檔不起瀏覽器：全部啟動都應落在底層替身而被拒。

import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import wpw from 'w-playwright'
import ChromeManager from '../src/chromeManager.mjs'
import { denied } from './tools/denyBrowser.mjs'

const fdTest = path.dirname(fileURLToPath(import.meta.url))
const fdTmp = path.join(fdTest, '_tmp', 'unit-denyBrowser')
const DIR = path.join(fdTmp, 'profile')
const REFUSED = { code: 'E_LAUNCH', message: 'browser launch failed' }

describe('unit-denyBrowser：測試端之瀏覽器底層替身', () => {

    // 本檔刻意造成之拒絕不留在紀錄內，也不印
    let n0 = 0
    let origWrite = null
    const taken = () => denied.slice(n0)

    before(() => fs.mkdirSync(fdTmp, { recursive: true }))
    after(() => fs.rmSync(fdTmp, { recursive: true, force: true }))
    beforeEach(() => {
        n0 = denied.length
        origWrite = process.stderr.write
        process.stderr.write = () => true
    })
    afterEach(() => {
        process.stderr.write = origWrite
        denied.length = n0
    })

    // 案內之替身；context 之 close() 由閘門扣住
    function installFake() {
        let release
        const gate = new Promise((resolve) => {
            release = resolve
        })
        let closed = false
        let launches = 0
        const restore = wpw.setBrowserTypeForTest({
            launch: () => Promise.reject(new Error('non-persistent launch must not be used')),
            launchPersistentContext: async () => {
                launches += 1
                return {
                    isClosed: () => closed,
                    pages: () => [{ url: () => 'about:blank' }],
                    once: () => {},
                    close: async () => {
                        await gate
                        closed = true
                    },
                }
            },
        })
        return { restore, release, launches: () => launches }
    }

    it('PW-07 沒有案內替身時，持久與非持久兩種啟動皆被拒並各記一項', async () => {
        await assert.rejects(new ChromeManager().open({ userDataDir: DIR }), REFUSED)
        await assert.rejects(wpw.launchChromium({ headless: true }), REFUSED)
        assert.deepEqual(taken(), [{ kind: 'launchPersistentContext', dir: DIR }, { kind: 'launch', dir: '' }])
    })

    it('PW-07 案內替身在時由其回應；還原時仍在排隊之 open（replace）隨後走到啟動 → 被底層拒絕', async () => {
        const fake = installFake()
        const m = new ChromeManager()
        assert.equal((await m.open({ userDataDir: DIR })).state, 'open')
        assert.deepEqual([fake.launches(), taken().length], [1, 0], '[前提] 由案內替身回應')
        const r = assert.rejects(m.open({ userDataDir: DIR, mode: 'replace' }), REFUSED)
        fake.restore() // 此時 replace 仍卡在關閉舊的
        fake.release()
        await r
        assert.deepEqual([fake.launches(), taken()], [1, [{ kind: 'launchPersistentContext', dir: DIR }]])
    })

    // 會走到啟動器之測試檔全集：匯入套件入口或 ChromeManager 者（含動態匯入），或經 apiHarness 起服務者
    it('PW-07 凡匯入 src 之啟動入口之測試檔皆匯入底層替身', () => {
        const RE_ENTRY = /['"]\.\.\/src\/(WScreenctl|chromeManager)\.mjs['"]/
        const RE_DENY = /^import [^\n]*['"]\.\/tools\/(denyBrowser|apiHarness)\.mjs['"]/m
        const read = (f) => fs.readFileSync(path.join(fdTest, f), 'utf8')
        const files = fs.readdirSync(fdTest).filter((f) => f.endsWith('.test.mjs'))
        const entries = files.filter((f) => RE_ENTRY.test(read(f)))
        assert.ok(entries.includes('chromeManager.test.mjs') && entries.includes('unit-exports.test.mjs'), '[前提] 靜態與動態匯入皆掃得到')
        assert.deepEqual(entries.filter((f) => !RE_DENY.test(read(f))), [])
        assert.match(read('tools/apiHarness.mjs'), /^import '\.\/denyBrowser\.mjs'$/m)
    })
})
