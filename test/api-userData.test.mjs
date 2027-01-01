// api：Chrome user data 資料夾之兩個入口（SC-n2；sgud/rule/rulebook.md〈UDD-01〉〈UDD-02〉）
//
// ①啟動：選項 fdUserData 給了而無效即以 SCREENCTL_CONFIG 拒絕啟動，且未佔用埠；有效值與環境變數轉為絕對路徑後交給 ChromeManager（UDD-03）。
// ②POST /chrome/open 之 userData：無效回 400 VALIDATION、訊息固定、回應不含工作目錄路徑，且不呼叫 ChromeManager。
// Chrome 以 opt.chromeManager 替身注入（只記錄 open 之引數），本檔不啟動瀏覽器、不建立 user data 資料夾。
//
// 同步方式：不 sleep。埠：固定 8796（>= 8000，不隨機）。

import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { rawRequest } from './tools/rawHttp.mjs'
import { makeHarness } from './tools/apiHarness.mjs'

const fdTest = path.dirname(fileURLToPath(import.meta.url))
const fdTmp = path.join(fdTest, '_tmp', 'api-userData')
const fdHome = path.join(fdTmp, 'home')

const TOKEN = 'userdata-token-0123456789abcdef'
const PORT = 8796

const auth = { authorization: `Bearer ${TOKEN}` }
const open = (body) => rawRequest({ port: PORT, method: 'POST', path: '/chrome/open', headers: auth, body })

describe('api-userData：Chrome user data 資料夾', function() {

    let dirs = []
    const chromeStub = {
        isOpen: () => false,
        snapshot: () => ({ state: 'closed' }),
        withPage: async () => {
            throw new Error('not used')
        },
        open: async (o) => {
            dirs.push(o.userDataDir)
            return { state: 'open' }
        },
        close: async () => ({ closed: false, reason: 'closed' }),
        shutdown: async () => ({ shutdown: true }),
    }
    const H = makeHarness({ defaults: () => ({ port: PORT, token: TOKEN, auditLog: false, chromeManager: chromeStub }) })

    before(() => {
        fs.rmSync(fdTmp, { recursive: true, force: true })
        fs.mkdirSync(fdHome, { recursive: true })
        H.clearEnv()
        H.useFakeHome(fdHome)
    })

    beforeEach(() => {
        dirs = []
    })

    afterEach(async () => {
        await H.stopAll()
        delete process.env.CHROME_USER_DATA
    })

    after(() => {
        H.restoreHome()
        H.restoreEnv()
        fs.rmSync(fdTmp, { recursive: true, force: true })
    })

    describe('啟動：選項 fdUserData 與環境變數 CHROME_USER_DATA', function() {

        // spec：給了而無效 → SCREENCTL_CONFIG、固定訊息，先於綁埠
        const BAD = [
            ['空字串', '', 'must be a non-empty string'],
            ['純空白', '   ', 'must be a non-blank string'],
            ['含 NUL 字元', 'a\0b', 'must not contain a NUL character'],
            ['數字', 123, 'must be a non-empty string'],
        ]
        for (const [name, v, must] of BAD) {
            it(`[SC-n2] fdUserData 為${name} → 啟動以 SCREENCTL_CONFIG 被拒，埠未被佔用`, async function() {
                await assert.rejects(H.start({ fdUserData: v }), (err) => {
                    assert.equal(err.code, 'SCREENCTL_CONFIG', `${err.code}：${err.message}`)
                    assert.equal(err.message, `refusing to start: invalid fdUserData: ${must}`)
                    return true
                })
                await assert.rejects(rawRequest({ port: PORT, path: '/health' }), (e) => e.code === 'ECONNREFUSED', `port ${PORT} 不應有人監聽`)
            })
        }

        // spec：優先序 環境變數 > 選項 > ./user_data；相對路徑以啟動當時之工作目錄轉為絕對（UDD-03，尾端分隔字元保留），絕對路徑照原字串交給 ChromeManager
        const ABS = `${fdTmp.replaceAll('\\', '/')}/x/../ud/`
        const GOOD = [
            ['皆未給 → ./user_data', undefined, undefined, path.resolve('user_data')],
            ['選項 null → ./user_data', undefined, null, path.resolve('user_data')],
            ['選項為相對路徑 → 選項（含尾端分隔字元）', undefined, 'test/_tmp/api-userData/../ud/', path.resolve('test/_tmp/ud') + path.sep],
            ['選項為絕對路徑 → 原字串', undefined, ABS, ABS],
            ['環境變數優先於選項', './env-ud', './opt-ud', path.resolve('env-ud')],
            ['環境變數已給時不檢查無效之選項', './env-ud', 123, path.resolve('env-ud')],
            ['環境變數純空白視為未給 → 選項', '   ', './opt-ud', path.resolve('opt-ud')],
        ]
        for (const [name, env, opt, want] of GOOD) {
            it(`[SC-n2] ${name}`, async function() {
                if (env !== undefined) process.env.CHROME_USER_DATA = env
                await H.start({ fdUserData: opt })
                const r = await open({})
                assert.deepEqual(r.json, { ok: true, state: 'open' })
                assert.deepEqual(dirs, [want])
            })
        }
    })

    describe('POST /chrome/open 之 userData', function() {

        // spec：無效 → 400 VALIDATION（與其他欄位無效時同一回應形狀）；純空白與含 NUL 為本輪新增之拒收，其餘為既有行為
        const BAD = [
            ['純空白', '   ', 'invalid userData: must be a non-blank string'],
            ['全形空白', '\u3000', 'invalid userData: must be a non-blank string'],
            ['含 NUL 字元', 'a\0b', 'invalid userData: must not contain a NUL character'],
            ['空字串', '', '"userData" is not allowed to be empty'],
            ['數字', 123, '"userData" must be a string'],
            ['null', null, '"userData" must be a string'],
        ]
        for (const [name, v, error] of BAD) {
            it(`[SC-n2] userData 為${name} → 400 VALIDATION、固定訊息，不呼叫 ChromeManager`, async function() {
                await H.start({})
                const r = await open({ userData: v, mode: 'replace' })
                assert.equal(r.status, 400, r.text)
                assert.deepEqual(r.json, { ok: false, error, code: 'VALIDATION', retry: 'never' })
                for (const cwd of [process.cwd(), process.cwd().replaceAll('\\', '/'), JSON.stringify(process.cwd()).slice(1, -1)]) {
                    assert.ok(!r.text.includes(cwd), `回應含工作目錄路徑：${r.text}`)
                }
                assert.deepEqual(dirs, [], '無效時不得走到 ChromeManager')
            })
        }

        it('[SC-n2] userData 有效 → 覆寫 server 之 fdUserData（相對者轉為絕對，絕對者原字串）；未給 → 用 fdUserData', async function() {
            const abs = `${fdTmp.replaceAll('\\', '/')}/y/../req`
            await H.start({ fdUserData: './server-ud' })
            for (const body of [{ userData: './req-ud/' }, { userData: ' req ud' }, { userData: abs }, {}]) {
                const r = await open(body)
                assert.deepEqual(r.json, { ok: true, state: 'open' })
            }
            assert.deepEqual(dirs, [path.resolve('req-ud') + path.sep, path.resolve(' req ud'), abs, path.resolve('server-ud')])
        })
    })
})
