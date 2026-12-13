// api：監聽埠無效時拒絕啟動（SC1；sgud/rule/rulebook.md〈PRT-01〉）
//
// 修前：選項 port 或環境變數 PORT 給了而無效（'abc'、0、65536…）時，靜默改用 7000——
// 使用者以為服務在 8080，實際在 7000（可能已被他人占用，或啟動在不預期之埠）。
// 修後：給了而無效即以 code 為 SCREENCTL_CONFIG 之錯誤拒絕啟動；g.mjs 印出訊息並以離開碼 1 結束。
// 本檔另釘住「有效值之行為不變」：環境變數 PORT 優先於選項 port、字串埠號轉為整數並反映於 token 檔名。
//
// 同步方式：不 sleep；子行程以 'exit' 事件判定結束（防懸置上限以真實計時器，只防事件永不來）。
// 埠：本檔固定使用 8791~8794（>= 8000，不隨機）。

import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { rawRequest } from './tools/rawHttp.mjs'
import { makeHarness } from './tools/apiHarness.mjs'
import { guard } from './tools/respTap.mjs'

const fdTest = path.dirname(fileURLToPath(import.meta.url))
const fdRoot = path.dirname(fdTest)
const fGm = path.join(fdRoot, 'g.mjs')
const fdTmp = path.join(fdTest, '_tmp', 'api-port')
const fdHome = path.join(fdTmp, 'home')

const TOKEN = 'port-token-0123456789abcdef'
const P1 = 8791
const P2 = 8792
const P3 = 8793
const P4 = 8794

const chromeStub = () => ({
    isOpen: () => false,
    snapshot: () => ({ state: 'closed' }),
    withPage: async () => {
        throw new Error('not used')
    },
    open: async () => ({ state: 'closed' }),
    close: async () => ({ closed: false, reason: 'closed' }),
    shutdown: async () => ({ shutdown: true }),
})

const H = makeHarness({ defaults: () => ({ token: TOKEN, auditLog: false, chromeManager: chromeStub() }) })

// 啟動並預期被拒：回傳錯誤；若竟然啟動成功則停掉再失敗（不留監聽中之伺服器）
async function startExpectRefuse(opt, label) {
    let srv = null
    let err = null
    try {
        srv = await H.start(opt)
    }
    catch (e) {
        err = e
    }
    if (srv) {
        const addr = srv.info && srv.info.port
        await H.stop(srv)
        assert.fail(`${label}: 應拒絕啟動，卻在 port ${addr} 啟動成功`)
    }
    assert.ok(err instanceof Error, `${label}: 應丟出 Error`)
    return err
}

const children = []

function runG({ name, env = {} }) {
    const fOut = path.join(fdTmp, `${name}.out.log`)
    const fErr = path.join(fdTmp, `${name}.err.log`)
    const out = fs.openSync(fOut, 'w')
    const err = fs.openSync(fErr, 'w')
    const e = {}
    for (const [k, v] of Object.entries(process.env)) {
        if (!k.startsWith('SCREENCTL_') && k !== 'PORT' && k !== 'CHROME_USER_DATA') e[k] = v
    }
    const child = spawn(process.execPath, [fGm], {
        cwd: fdRoot,
        env: { ...e, HOME: fdHome, USERPROFILE: fdHome, SCREENCTL_AUDIT_LOG_FILE: path.join(fdTmp, `${name}.audit.jsonl`), ...env },
        windowsHide: true,
        stdio: ['ignore', out, err],
    })
    fs.closeSync(out)
    fs.closeSync(err)
    const h = {
        child,
        exited: new Promise((resolve) => child.once('exit', (code, signal) => resolve({ code, signal }))),
        stdout: () => fs.readFileSync(fOut, 'utf8'),
        stderr: () => fs.readFileSync(fErr, 'utf8'),
    }
    children.push(h)
    return h
}

async function killChild(h) {
    if (h.child.exitCode === null && h.child.signalCode === null) h.child.kill()
    await h.exited
}

describe('api-port：監聽埠無效即拒絕啟動', function() {

    before(() => {
        fs.rmSync(fdTmp, { recursive: true, force: true })
        fs.mkdirSync(fdHome, { recursive: true })
        H.clearEnv()
        H.useFakeHome(fdHome)
    })

    after(async () => {
        await H.stopAll()
        for (const h of children) await killChild(h)
        H.restoreHome()
        H.restoreEnv()
        fs.rmSync(fdTmp, { recursive: true, force: true })
    })

    afterEach(async () => {
        await H.stopAll()
        delete process.env.PORT
    })

    describe('WScreenctl(opt)', function() {

        // spec（SC1）：給了而無效 → SCREENCTL_CONFIG 拒啟，不改用 7000
        for (const [label, v] of [['0', 0], ['65536', 65536], ['-1', -1], ['非數字字串', 'abc'], ['十六進位寫法', '0x1F90'], ['小數', 8080.5], ['Infinity', Infinity]]) {
            it(`opt.port＝${label} → SCREENCTL_CONFIG，訊息指出 port 與範圍`, async function() {
                const err = await startExpectRefuse({ port: v }, `opt.port=${label}`)
                assert.equal(err.code, 'SCREENCTL_CONFIG', `code 應為 SCREENCTL_CONFIG（實際 ${err.code}：${err.message}）`)
                assert.ok(err.message.startsWith('refusing to start: '), err.message)
                assert.ok(/port/i.test(err.message) && /1 to 65535/.test(err.message), err.message)
            })
        }

        it('環境變數 PORT 無效、選項 port 有效 → 拒啟（env 已給：不退回選項，也不改用 7000）', async function() {
            process.env.PORT = 'abc'
            const err = await startExpectRefuse({ port: P1 }, 'PORT=abc,opt.port=有效')
            assert.equal(err.code, 'SCREENCTL_CONFIG', `${err.code}：${err.message}`)
            assert.ok(/PORT/.test(err.message), `訊息應指出 PORT: ${err.message}`)
            // 正向證據：被拒時 opt.port 指定之埠沒有被占用（沒有靜默啟動在該埠）
            await assert.rejects(rawRequest({ port: P1, path: '/health' }), (e) => e.code === 'ECONNREFUSED', `port ${P1} 不應有人監聽`)
        })

        it('環境變數 PORT＝0 → 拒啟', async function() {
            process.env.PORT = '0'
            const err = await startExpectRefuse({ port: P1 }, 'PORT=0')
            assert.equal(err.code, 'SCREENCTL_CONFIG', `${err.code}：${err.message}`)
        })

        it('環境變數 PORT 為空字串 → 視為未給，使用 opt.port', async function() {
            process.env.PORT = ''
            const srv = await H.start({ port: P2 })
            assert.equal(srv.info.port, P2)
        })

        // 有效值之行為不變（回歸）
        it('環境變數 PORT 優先於 opt.port', async function() {
            process.env.PORT = String(P3)
            const srv = await H.start({ port: P1 })
            assert.equal(srv.info.port, P3)
            const r = await rawRequest({ port: P3, path: '/health' })
            assert.equal(r.status, 200)
        })

        it('字串埠號轉為整數：實際監聽該埠，token 檔名含該埠（token-<port>）', async function() {
            const srv = await H.start({ port: String(P4), token: undefined })
            assert.equal(srv.info.port, P4)
            assert.ok(fs.existsSync(path.join(fdHome, '.w-screenctl', `token-${P4}`)), '預設 token 檔應為 token-<埠號>')
        })
    })

    describe('node g.mjs（環境變數 PORT）', function() {

        // 於 g.mjs 觀察之行為：無效 PORT 時，離開碼 1、stderr 載明 refusing to start（固定訊息）、沒有任何埠被監聽
        for (const v of ['abc', '0', '70000']) {
            it(`PORT=${v} → 離開碼 1、stderr 為 refusing to start 訊息`, async function() {
                const h = runG({ name: `bad-${v}`, env: { PORT: v } })
                try {
                    // 期限 10 秒：真實拒啟於 1 秒內結束；修前或變異（無效值改用 7000 常駐）時 3 案各等滿期限，總時長須小於變異檢查之單一變異逾時
                    const x = await guard(h.exited, `g.mjs(PORT=${v}) 應拒啟並結束（修前：改用 7000 常駐，不會結束）`, 10000)
                    assert.equal(x.code, 1, `離開碼應為 1（實際 ${x.code}）\nstdout:\n${h.stdout()}\nstderr:\n${h.stderr()}`)
                    const msg = h.stderr()
                    assert.ok(msg.includes('refusing to start: '), `stderr 應含 refusing to start：${msg}`)
                    assert.ok(/PORT/.test(msg) && /1 to 65535/.test(msg), `stderr 應指出 PORT 與範圍：${msg}`)
                }
                finally {
                    await killChild(h)
                }
            })
        }
    })
})
