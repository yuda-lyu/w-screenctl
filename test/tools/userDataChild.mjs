// unit-userDataCwd.test.mjs 之子行程：於甲夾啟動（或呼叫）後切換至乙夾，再走到啟動 Chrome 之處；以 stdout 最後一行輸出 JSON 結果
//
// 另起行程：process.chdir 對整個行程有效，不於 mocha 行程內切換。
// 瀏覽器：底層拒絕替身（denyBrowser.mjs）之上再疊一個只記錄資料夾之替身，不啟動任何瀏覽器。
// 引數：<甲夾絕對路徑> <乙夾絕對路徑> <案名> <埠>
import fs from 'node:fs'
import path from 'node:path'
import wpw from 'w-playwright'
import WScreenctl from '../../src/WScreenctl.mjs'
import ChromeManager from '../../src/chromeManager.mjs'
import { rawRequest } from './rawHttp.mjs'
import './denyBrowser.mjs'

const [fdA, fdB, kind, sPort] = process.argv.slice(2)
const port = Number(sPort)
const TOKEN = 'userdata-token-0123456789abcdef'

const dirs = [] // 交給瀏覽器啟動器之資料夾

// 服務：opt 為選項，env 為 CHROME_USER_DATA，body 為 /chrome/open 之內容
const SERVER = {
    'def': {},
    'opt': { opt: { fdUserData: './ud' } },
    'opt-dots': { opt: { fdUserData: 'sub/../ud' } },
    'env': { env: './ud' },
    'body': { body: { userData: './ud' } },
    'opt-abs': { opt: { fdUserData: path.join(fdA, 'ud') } },
    'body-abs': { body: { userData: path.join(fdA, 'ud') } },
}

async function viaServer(c) {
    if (c.env !== undefined) process.env.CHROME_USER_DATA = c.env
    process.chdir(fdA)
    const s = await WScreenctl({ port, token: TOKEN, auditLog: false, ...c.opt })
    process.chdir(fdB)
    try {
        const r = await rawRequest({ port, method: 'POST', path: '/chrome/open', headers: { authorization: `Bearer ${TOKEN}` }, body: c.body || {} })
        return r.status
    }
    finally {
        await s.stop({ timeout: 3000 })
    }
}

// 直接用 ChromeManager：前一個 open 尚在啟動時排入第二個，其後才切換工作目錄
async function viaManager(dir, gate) {
    const m = new ChromeManager()
    process.chdir(fdA)
    const p1 = m.open({ userDataDir: path.join(fdA, 'first') }).catch(() => {})
    const p2 = m.open({ userDataDir: dir }).catch(() => {})
    process.chdir(fdB)
    gate.open()
    await p1
    await p2
    return 0
}

async function main() {
    const gate = {}
    const pmGate = new Promise((resolve) => {
        gate.open = resolve
    })
    wpw.setBrowserTypeForTest({
        launch: async () => {
            throw new Error('non-persistent launch must not be used')
        },
        launchPersistentContext: async (dir) => {
            dirs.push(dir)
            if (path.basename(dir) === 'first') await pmGate
            throw new Error('stop here')
        },
    })
    const status = SERVER[kind]
        ? await viaServer(SERVER[kind])
        : await viaManager({ 'queue': './ud', 'queue-abs': path.join(fdA, 'ud') }[kind], gate)
    console.log(JSON.stringify({ status, dirs, cwd: fs.realpathSync.native(process.cwd()) }))
}

main()
