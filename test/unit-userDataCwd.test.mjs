// unit：Chrome user data 夾之相對路徑於啟動（或呼叫）當下定案（sgud/rule/rulebook_common.md〈UDD-03〉）
//
// 規格：
//   ①服務：預設之 ./user_data、選項 fdUserData、環境變數 CHROME_USER_DATA 與 /chrome/open 之 userData 為相對路徑者，皆以啟動當時之工作目錄為準；
//   ②ChromeManager.open()：以呼叫當時之工作目錄為準，排隊期間切換者亦同；
//   ③絕對路徑與工作目錄無關。
// 以子行程進行：於甲夾啟動後切換至放有同名資料夾之乙夾，再開 Chrome（替身，只記錄資料夾）；夾須建在甲而乙夾逐位不變。
// 埠：固定 8813（>= 8000，不隨機），各案依序使用。

import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const fdTest = path.dirname(fileURLToPath(import.meta.url))
const fdTmp = path.join(fdTest, '_tmp', 'unit-userDataCwd')
const fpChild = path.join(fdTest, 'tools', 'userDataChild.mjs')
const PORT = 8813

// 夾內全部項目（相對路徑 → 內容或 'dir'）
const snap = (fd) => {
    const r = {}
    for (const e of fs.readdirSync(fd, { withFileTypes: true, recursive: true })) {
        const p = path.join(e.parentPath, e.name)
        r[path.relative(fd, p).replaceAll('\\', '/')] = e.isDirectory() ? 'dir' : fs.readFileSync(p, 'utf8')
    }
    return r
}

function run(kind) {
    const fd = path.join(fdTmp, kind)
    const [a, b, home] = ['a', 'b', 'home'].map((k) => path.join(fd, k))
    for (const d of [path.join(a, 'sub'), path.join(b, 'sub'), home]) fs.mkdirSync(d, { recursive: true })
    for (const d of ['ud', 'user_data']) {
        fs.mkdirSync(path.join(b, d))
        fs.writeFileSync(path.join(b, d, 'keep.txt'), `old-${d}`)
    }
    const a0 = snap(a)
    const b0 = snap(b)
    const env = { ...process.env, HOME: home, USERPROFILE: home }
    for (const k of Object.keys(env)) {
        if (k.startsWith('SCREENCTL_') || k === 'PORT' || k === 'CHROME_USER_DATA') delete env[k]
    }
    const s = spawnSync(process.execPath, [fpChild, a, b, kind, String(PORT)], { env, encoding: 'utf8', windowsHide: true, timeout: 120000 })
    assert.equal(s.status, 0, s.stderr)
    const r = JSON.parse(s.stdout.trim().split('\n').pop())
    // 前提：子行程確已切換至乙夾，否則本案無鑑別力
    assert.equal(r.cwd, fs.realpathSync.native(b))
    return { r, a, added: Object.keys(snap(a)).filter((k) => !(k in a0)), same: JSON.stringify(snap(b)) === JSON.stringify(b0) }
}

describe('unit-userDataCwd：user data 夾之相對路徑於啟動或呼叫當下定案', function() {
    this.timeout(180000)

    before(() => {
        fs.rmSync(fdTmp, { recursive: true, force: true })
        fs.mkdirSync(fdTmp, { recursive: true })
    })

    after(() => {
        fs.rmSync(fdTmp, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 })
    })

    for (const [kind, name, dir] of [
        ['def', '皆未給（預設 ./user_data）', 'user_data'],
        ['opt', '選項 fdUserData 為相對路徑', 'ud'],
        ['opt-dots', '選項 fdUserData 為含 .. 之相對路徑', 'ud'],
        ['env', '環境變數 CHROME_USER_DATA 為相對路徑', 'ud'],
        ['body', '/chrome/open 之 userData 為相對路徑', 'ud'],
        ['opt-abs', '選項 fdUserData 為絕對路徑', 'ud'],
        ['body-abs', '/chrome/open 之 userData 為絕對路徑', 'ud'],
    ]) {
        it(`UDD-03 服務：${name} → 啟動後切換工作目錄，夾仍在啟動當時之工作目錄`, () => {
            const t = run(kind)
            assert.deepEqual(t.r.dirs, [path.join(t.a, dir)])
            assert.deepEqual(t.added, [dir])
            assert.equal(t.same, true, '乙夾不得變動')
        })
    }

    for (const [kind, name] of [['queue', '相對路徑'], ['queue-abs', '絕對路徑']]) {
        it(`UDD-03 ChromeManager.open()：${name}，排隊期間切換工作目錄 → 夾仍在呼叫當時之工作目錄`, () => {
            const t = run(kind)
            assert.deepEqual(t.r.dirs, [path.join(t.a, 'first'), path.join(t.a, 'ud')])
            assert.deepEqual(t.added.sort(), ['first', 'ud'])
            assert.equal(t.same, true, '乙夾不得變動')
        })
    }
})
