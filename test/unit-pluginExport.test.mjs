// 匯出外掛資料夾（規則帳本 PLG-11）：內容、更新、拒絕覆寫、命令列；權限與彈出頁之文字
// 臨時檔：test/_tmp/unit-pluginExport/（after 刪除）
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import exportPlugin from '../src/exportPlugin.mjs'

const TMP = path.resolve('test/_tmp/unit-pluginExport')
const CODE = 'pairing-code-0123456789'
const { version } = JSON.parse(fs.readFileSync('package.json', 'utf8'))

const list = (fd, base = '') => fs.readdirSync(path.join(fd, base), { withFileTypes: true }).flatMap((e) => {
    const name = base ? `${base}/${e.name}` : e.name
    return e.isDirectory() ? list(fd, name) : [name]
}).sort()
const read = (...p) => fs.readFileSync(path.join(...p), 'utf8')
const readJson = (...p) => JSON.parse(read(...p))
const fresh = (name) => path.join(TMP, name)

describe('unit-pluginExport：匯出外掛資料夾', () => {

    before(() => fs.rmSync(TMP, { recursive: true, force: true }))
    after(() => fs.rmSync(TMP, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }))

    it('PLG-11 chrome 與 edge：內容相同，為核心與殼之全部檔案原樣複製，manifest 之版本為套件版本', async () => {
        const [a, b] = [fresh('a/b/chrome'), fresh('edge')]
        assert.deepEqual(await exportPlugin(a, { browser: 'chrome' }), { success: a })
        assert.deepEqual(await exportPlugin(b, { browser: 'edge' }), { success: b })
        const want = [...list('src/plugin/core'), ...list('src/plugin/chromium'), 'w-screenctl.json'].sort()
        assert.deepEqual(list(a), want)
        assert.deepEqual(list(b), want)
        for (const name of want) {
            assert.ok(fs.readFileSync(path.join(a, name)).equals(fs.readFileSync(path.join(b, name))), name)
            if (['manifest.json', 'w-screenctl.json'].includes(name)) continue
            const src = ['core', 'chromium'].map((fd) => path.join('src/plugin', fd, name)).find((f) => fs.existsSync(f))
            assert.ok(fs.readFileSync(src).equals(fs.readFileSync(path.join(a, name))), `${name} 須與原始碼相同`)
        }
        assert.deepEqual(readJson(a, 'manifest.json'), { ...readJson('src/plugin/chromium/manifest.json'), version: version.split('-')[0] })
        assert.equal(list(a).includes('config.json'), false, '沒有給位址與配對碼者不寫設定')
    })

    it('PLG-11 匯出之檔案只引用同夾之檔案：不含第三方程式，不載入遠端內容', async () => {
        const fd = fresh('closed')
        await exportPlugin(fd, { browser: 'chrome' })
        const names = list(fd)
        const js = names.filter((n) => n.endsWith('.js'))
        assert.ok(js.length >= 9)
        let n = 0
        for (const name of js) {
            for (const [, from] of read(fd, name).matchAll(/^import\s[^'\n]*'([^']+)'/gm)) {
                assert.match(from, /^\.\/[\w-]+\.js$/, `${name} 引用 ${from}`)
                assert.ok(names.includes(from.slice(2)), `${name} 引用不存在之 ${from}`)
                n += 1
            }
        }
        assert.ok(n >= 10)
        const html = read(fd, 'popup.html')
        for (const [, ref] of html.matchAll(/(?:src|href)="([^"]+)"/g)) assert.ok(names.includes(ref), ref)
        assert.equal(/https?:\/\//.test(html + read(fd, 'popup.css')), false)
    })

    it('PLG-11 給了位址與配對碼者寫入 config.json，其餘檔案相同；不合格者不寫任何檔案', async () => {
        const fd = fresh('config')
        assert.deepEqual(await exportPlugin(fd, { browser: 'chrome', server: 'http://127.0.0.1:7000/', token: CODE }), { success: fd })
        assert.deepEqual(readJson(fd, 'config.json'), { server: 'http://127.0.0.1:7000', token: CODE })
        if (process.platform !== 'win32') assert.equal(fs.statSync(path.join(fd, 'config.json')).mode & 0o777, 0o600)
        const bad = {
            'browser 未給': {},
            'browser 不在表上': { browser: 'safari' },
            'browser 為內建名稱': { browser: 'toString' },
            'browser 大小寫不同': { browser: 'Chrome' },
            'server 含路徑': { browser: 'chrome', server: 'http://127.0.0.1:7000/a' },
            'server 協定不符': { browser: 'chrome', server: 'ws://127.0.0.1:7000' },
            'server 空字串': { browser: 'chrome', server: '' },
            'token 過短': { browser: 'chrome', token: 'short' },
            'token 含空白': { browser: 'chrome', token: `${CODE} x` },
            'token 為 null': { browser: 'chrome', token: null },
        }
        for (const [name, opt] of Object.entries(bad)) {
            const target = fresh('bad')
            const r = await exportPlugin(target, opt)
            assert.deepEqual(Object.keys(r), ['error'], name)
            assert.equal(r.error.includes(CODE), false, `${name}：訊息不含所給之配對碼`)
            assert.equal(fs.existsSync(target), false, name)
        }
        for (const opt of [undefined, null]) assert.ok((await exportPlugin(fresh('bad'), opt)).error)
    })

    it('PLG-11 先前匯出者更新：多餘之檔移除、舊內容換新；改不給配對碼者舊設定檔一併移除', async () => {
        const fd = fresh('update')
        await exportPlugin(fd, { browser: 'chrome', token: CODE })
        const mark = readJson(fd, 'w-screenctl.json')
        fs.writeFileSync(path.join(fd, 'old.js'), 'old')
        fs.writeFileSync(path.join(fd, 'w-screenctl.json'), JSON.stringify({ ...mark, files: [...mark.files, 'old.js'] }))
        fs.writeFileSync(path.join(fd, 'popup.js'), 'changed')
        assert.deepEqual(await exportPlugin(fd, { browser: 'edge' }), { success: fd })
        const names = list(fd)
        assert.deepEqual([names.includes('old.js'), names.includes('config.json')], [false, false])
        assert.equal(read(fd, 'popup.js'), read('src/plugin/core/popup.js'))
    })

    it('PLG-11 另有他物者拒絕，一個檔案都不改：一般資料夾、多出檔案、他人之標記、目標為檔案', async () => {
        const cases = {
            other: (fd) => fs.writeFileSync(path.join(fd, 'mine.txt'), 'mine'),
            mark: (fd) => fs.writeFileSync(path.join(fd, 'w-screenctl.json'), JSON.stringify({ name: 'other', files: [] })),
            broken: (fd) => fs.writeFileSync(path.join(fd, 'w-screenctl.json'), 'x'),
            fd: (fd) => fs.mkdirSync(path.join(fd, 'empty')),
        }
        for (const [name, fill] of Object.entries(cases)) {
            const fd = fresh(`own-${name}`)
            fs.mkdirSync(fd, { recursive: true })
            fill(fd)
            const before = fs.readdirSync(fd)
            assert.match((await exportPlugin(fd, { browser: 'chrome' })).error, /contains other files/, name)
            assert.deepEqual(fs.readdirSync(fd), before, name)
        }
        const mixed = fresh('own-mixed')
        await exportPlugin(mixed, { browser: 'chrome' })
        fs.writeFileSync(path.join(mixed, 'mine.txt'), 'mine')
        fs.writeFileSync(path.join(mixed, 'popup.js'), 'changed')
        assert.match((await exportPlugin(mixed, { browser: 'chrome' })).error, /contains other files/)
        assert.deepEqual([read(mixed, 'mine.txt'), read(mixed, 'popup.js')], ['mine', 'changed'])
        const file = fresh('a-file')
        fs.writeFileSync(file, 'x')
        assert.match((await exportPlugin(file, { browser: 'chrome' })).error, /not a folder/)
        assert.equal(read(file), 'x')
        const empty = fresh('own-empty')
        fs.mkdirSync(empty)
        assert.deepEqual(await exportPlugin(empty, { browser: 'chrome' }), { success: empty }, '對照：空資料夾可用')
    })

    it('PLG-11 路徑不是文字、空白、含 NUL 者回 error，不拋錯', async () => {
        for (const fd of [undefined, null, 5, {}, '', '  ', `a${String.fromCharCode(0)}b`]) {
            assert.deepEqual(Object.keys(await exportPlugin(fd, { browser: 'chrome' })), ['error'], String(fd))
        }
    })

    it('PLG-11 命令列：做完即結束、不啟動伺服器；失敗與單獨使用相關旗標者離開碼不為 0', () => {
        const run = (...args) => spawnSync(process.execPath, ['g.mjs', ...args], { encoding: 'utf8', windowsHide: true, timeout: 30000, env: { ...process.env, SCREENCTL_TOKEN: '' } })
        const fd = fresh('cli')
        const ok = run('--export-plugin', fd, '--browser', 'edge', '--server', 'http://127.0.0.1:7000')
        assert.deepEqual([ok.status, ok.stdout.trim()], [0, `extension folder: ${fd}`])
        assert.deepEqual(readJson(fd, 'config.json'), { server: 'http://127.0.0.1:7000' })
        const noBrowser = run('--export-plugin', fresh('cli2'))
        assert.equal(noBrowser.status, 1)
        assert.match(noBrowser.stderr, /invalid browser/)
        for (const args of [['--browser', 'chrome'], ['--server', 'http://127.0.0.1:7000']]) {
            const r = run(...args)
            assert.equal(r.status, 2, args[0])
            assert.match(r.stderr, /only used with --export-plugin/)
        }
    })

    it('PLG-11 權限只有 debugger、storage；不讀網頁、不收其他網頁與外掛之訊息；最低版本 121', () => {
        const m = readJson('src/plugin/chromium/manifest.json')
        assert.deepEqual(m.permissions, ['debugger', 'storage'])
        for (const k of ['host_permissions', 'optional_permissions', 'optional_host_permissions', 'content_scripts', 'externally_connectable', 'web_accessible_resources', 'content_security_policy']) assert.equal(k in m, false, k)
        assert.deepEqual([m.manifest_version, m.minimum_chrome_version], [3, '121'])
    })

    it('PLG-11 彈出頁之文字：兩種語系之鍵相同且不為空；程式用到者皆有，沒有多餘者', () => {
        const [zh, en] = ['zh_TW', 'en'].map((l) => readJson('src/plugin/core/_locales', l, 'messages.json'))
        assert.deepEqual(Object.keys(zh).sort(), Object.keys(en).sort())
        for (const t of [zh, en]) for (const [k, v] of Object.entries(t)) assert.ok(typeof v.message === 'string' && v.message.trim() !== '', k)
        const control = read('src/plugin/core/control.js')
        const link = read('src/plugin/core/link.js')
        const codes = new Set(['stopped', 'cancelled', 'closed', 'crashed', 'unsupported', 'replaced', 'released', 'stopping', 'page'])
        for (const s of [control, link]) for (const [, code] of s.matchAll(/(?:genFail|end)\('([a-z]+)'/g)) codes.add(code)
        for (const code of ['peer', 'pairing', 'protocol', 'connect']) { // 不是直接寫在呼叫內者
            assert.ok((control + link).includes(`'${code}'`), `${code} 須由程式用到`)
            codes.add(code)
        }
        codes.delete('proof') // 由 control.js 換成 peer 或 pairing
        const html = read('src/plugin/core/popup.html')
        const used = [
            'appName', 'appDesc', 'untitled', 'tokenSaved',
            ...['idle', 'connecting', 'on', 'lost'].map((v) => `phase_${v}`),
            ...[...codes].map((v) => `error_${v}`),
            ...[...html.matchAll(/data-text="(\w+)"/g)].map((m) => m[1]),
        ]
        assert.deepEqual([...new Set(used)].sort(), Object.keys(zh).sort())
    })

    it('PLG-11 編譯之清單：匯出外掛之函數不列入 dist；src 第一層各檔不同時有預設與具名匯出（編譯會中止）', () => {
        assert.match(fs.readFileSync('toolg/gDistRollup.mjs', 'utf8'), /filter\(\(fn\) => fn !== 'exportPlugin\.mjs'\)/)
        const files = fs.readdirSync('src').filter((fn) => fn.endsWith('.mjs'))
        assert.ok(files.includes('exportPlugin.mjs') && files.includes('pluginLink.mjs'))
        const mixed = files.filter((fn) => {
            const s = fs.readFileSync(path.join('src', fn), 'utf8')
            return /^export default /m.test(s) && /^export (?!default )/m.test(s)
        })
        assert.deepEqual(mixed, [])
    })

    it('PLG-11 核心不判斷是哪一種瀏覽器，也不用除錯協定：差異全在殼', () => {
        for (const name of fs.readdirSync('src/plugin/core').filter((n) => n.endsWith('.js'))) {
            const code = read('src/plugin/core', name).replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')
            assert.equal(/chrome\.debugger|chrome\.scripting|userAgent|moz-extension|chrome-extension/.test(code), false, name)
            if (name !== 'protocol.js') assert.equal(/firefox|chromium|\bedge\b/i.test(code), false, name)
        }
    })

})
