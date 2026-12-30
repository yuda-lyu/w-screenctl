// unit：src/auditLog.mjs 之輪替——要嘛全部完成，要嘛檔案與名稱全部回到輪替之前；POSIX 下輪替檔之權限
// 規則見 sgud/rule/rulebook.md 之 AUD-05。紀錄檔一律寫在 test/_tmp/unit-auditRotate/，不碰使用者目錄。

import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createAuditLogger } from '../src/auditLog.mjs'

const fdTmp = path.join(path.dirname(fileURLToPath(import.meta.url)), '_tmp', 'unit-auditRotate')

// 每一行為 {"n":<編號>,"pad":"xxxxxxxxxx"}，兩行約 60 位元組；上限 80 位元組，故目前檔已有兩行時，再寫一行即輪替
const MAX = 80
const row = (n) => ({ n, pad: 'x'.repeat(10) })
const text = (...ns) => ns.map((n) => JSON.stringify(row(n)) + '\n').join('')
const eperm = () => Object.assign(new Error('EPERM: operation not permitted'), { code: 'EPERM' })

describe('unit-auditRotate', () => {

    before(() => fs.mkdirSync(fdTmp, { recursive: true }))
    after(() => fs.rmSync(fdTmp, { recursive: true, force: true }))

    // 夾具：目前檔與 keep 份備份皆有內容（編號由新到舊遞減）
    // shouldFail(k)：第 k 個（自 0 起）屬於輪替之 renameSync／rmSync 是否失敗；k 於每次寫入重新計數，調降份數時之刪除（編號大於 keep 者）不計
    function mk(name, keep, { existing = keep, extra = {} } = {}) {
        const d = path.join(fdTmp, name)
        fs.rmSync(d, { recursive: true, force: true })
        fs.mkdirSync(d, { recursive: true })
        const file = path.join(d, 'a.jsonl')
        fs.writeFileSync(file, text(100, 101))
        for (let i = 1; i <= existing; i++) fs.writeFileSync(`${file}.${i}`, text(100 - 2 * i, 101 - 2 * i))
        const c = { k: 0, shouldFail: () => false, warns: [] }
        const step = (p) => {
            const m = /\.(\d+)$/.exec(p)
            if (m && Number(m[1]) > keep) return
            const k = c.k
            c.k += 1
            if (c.shouldFail(k)) throw eperm()
        }
        const fsApi = {
            ...fs,
            renameSync(a, b) {
                step(a)
                return fs.renameSync(a, b)
            },
            rmSync(p, o) {
                step(p)
                return fs.rmSync(p, o)
            },
            ...extra,
        }
        const lg = createAuditLogger({ file, maxBytes: MAX, keep }, { fsApi, warn: (m) => c.warns.push(m), platform: 'win32' })
        c.write = (n) => {
            c.k = 0
            lg.write(row(n))
        }
        // 夾內全部檔案之名稱與內容
        c.snap = () => Object.fromEntries(fs.readdirSync(d).sort().map((n) => [n, fs.readFileSync(path.join(d, n), 'utf8')]))
        c.rows = () => Object.values(c.snap()).join('').split('\n').filter((s) => s !== '').sort()
        c.file = file
        return c
    }

    // 輪替成功後應有之內容：新的一行、原目前檔，以及除最舊一份外之各備份
    const rotated = (n, keep) => {
        const r = { 'a.jsonl': text(n) }
        for (let i = 1; i <= keep; i++) r[`a.jsonl.${i}`] = text(102 - 2 * i, 103 - 2 * i)
        return r
    }

    // 各保留份數下，一次輪替共有幾個步驟（以成功之一次計數）
    const countSteps = (keep) => {
        const c = mk(`count${keep}`, keep)
        c.write(1)
        assert.deepEqual(c.snap(), rotated(1, keep), `[前提] keep=${keep} 之輪替成功`)
        return c.k
    }

    for (const keep of [0, 1, 3]) {

        it(`A04 keep=${keep}：任一步驟失敗一次 → 全部檔案之名稱與內容同輪替之前、警告一次；下一次寫入即完成輪替`, () => {
            const n = countSteps(keep)
            assert.ok(n >= 4, `[前提] 步驟數 ${n}`)
            for (let bad = 0; bad < n; bad++) {
                const c = mk(`once${keep}`, keep)
                const pre = c.snap()
                c.shouldFail = (k) => k === bad
                c.write(1)
                assert.deepEqual(c.snap(), pre, `第 ${bad} 步失敗後`)
                assert.equal(c.warns.length, 1, `第 ${bad} 步失敗之警告`)
                c.shouldFail = () => false
                c.write(2)
                assert.deepEqual(c.snap(), rotated(2, keep), `第 ${bad} 步恢復後`)
            }
        })

        it(`A04 keep=${keep}：任一步驟持續失敗 → 每次寫入後各檔皆同第一次失敗之前；恢復後完成輪替`, () => {
            const n = countSteps(keep)
            for (let bad = 0; bad < n; bad++) {
                const c = mk(`always${keep}`, keep)
                const pre = c.snap()
                c.shouldFail = (k) => k === bad
                for (let i = 1; i <= 5; i++) {
                    c.write(i)
                    assert.deepEqual(c.snap(), pre, `第 ${bad} 步持續失敗，第 ${i} 次寫入後`)
                }
                assert.equal(c.warns.length, 1, '連續失敗只警告一次')
                c.shouldFail = () => false
                c.write(9)
                assert.deepEqual(c.snap(), rotated(9, keep), `第 ${bad} 步恢復後`)
            }
        })

        it(`A04 keep=${keep}：自某步起連改回名稱亦失敗 → 既有紀錄一行不少、也不另開新檔；恢復後先改回再輪替`, () => {
            const n = countSteps(keep)
            for (let bad = 0; bad < n; bad++) {
                const c = mk(`stuck${keep}`, keep)
                const pre = c.rows()
                c.shouldFail = (k) => k >= bad
                c.write(1)
                assert.deepEqual(c.rows(), pre, `自第 ${bad} 步起失敗，第 1 次寫入後`)
                c.shouldFail = () => true
                for (let i = 2; i <= 4; i++) {
                    c.write(i)
                    assert.deepEqual(c.rows(), pre, `自第 ${bad} 步起失敗，第 ${i} 次寫入後`)
                }
                c.shouldFail = () => false
                c.write(9)
                assert.deepEqual(c.snap(), rotated(9, keep), `自第 ${bad} 步起失敗，恢復後`)
            }
        })
    }

    it('A04 備份未滿：中途失敗 → 同輪替之前；成功時依序往後，不刪除任何一份', () => {
        const c = mk('partial', 3, { existing: 1 })
        const pre = c.snap()
        c.shouldFail = (k) => k === 4 // 前兩步清除殘留之暫存檔，其後依序改名目前檔、.1、暫存檔
        c.write(1)
        assert.deepEqual(c.snap(), pre)
        c.shouldFail = () => false
        c.write(2)
        assert.deepEqual(c.snap(), { 'a.jsonl': text(2), 'a.jsonl.1': text(100, 101), 'a.jsonl.2': text(98, 99) })
    })

    // 使 c 停在「目前檔已改名而改不回」：第 3 步（索引 2）改名目前檔成功，其後全部失敗
    const stick = (c) => {
        c.shouldFail = (k) => k >= 3
        c.write(1)
        assert.equal(fs.existsSync(c.file), false, '[前提] 目前檔仍在暫存名')
        c.shouldFail = () => false
    }

    it('A04 改不回期間目前檔已由他人重新建立 → 不覆寫該檔', () => {
        const c = mk('recreated', 1)
        stick(c)
        fs.writeFileSync(c.file, text(777))
        c.write(2)
        assert.equal(fs.readFileSync(c.file, 'utf8'), text(777, 2))
        assert.equal(c.warns.length, 1)
    })

    it('A04 改不回期間暫存檔已被他人刪除 → 不再等它，照常寫入', () => {
        const c = mk('vanished', 1)
        stick(c)
        fs.rmSync(`${c.file}.rotating`)
        c.write(2)
        assert.equal(fs.readFileSync(c.file, 'utf8'), text(2))
        assert.equal(fs.readFileSync(`${c.file}.1`, 'utf8'), text(98, 99))
    })

    it('A04 上次行程於輪替中途結束所殘留之暫存檔：下一次輪替時清除，不留在夾內', () => {
        const c = mk('leftover', 2)
        for (const s of ['rotating', 'dropping']) fs.writeFileSync(`${c.file}.${s}`, text(555))
        c.write(1)
        assert.deepEqual(c.snap(), rotated(1, 2))
    })

    it('A04 夾內名稱相近而非輪替檔者（.0、.-1、.old）→ 輪替時不動它們', () => {
        for (const keep of [0, 2]) {
            const c = mk('foreign', keep)
            const others = { 'a.jsonl.0': text(600), 'a.jsonl.-1': text(601), 'a.jsonl.old': text(602) }
            for (const [n, s] of Object.entries(others)) fs.writeFileSync(path.join(path.dirname(c.file), n), s)
            c.write(1)
            assert.deepEqual(c.snap(), { ...rotated(1, keep), ...others }, `keep=${keep}`)
        }
    })

    it('A04 寫入後恰為上限 → 不輪替；超過上限 1 位元組 → 輪替。目前檔只有 1 位元組者亦依同一算法', () => {
        for (const [label, before, over, names] of [
            ['恰為上限', text(8, 9), 0, ['a.jsonl']],
            ['超過 1 位元組', text(8, 9), 1, ['a.jsonl', 'a.jsonl.1']],
            ['目前檔 1 位元組，超過 1 位元組', '\n', 1, ['a.jsonl', 'a.jsonl.1']],
            ['目前檔為空，單筆即超過上限', '', 1, ['a.jsonl']],
        ]) {
            const c = mk('limit', 1, { existing: 0 })
            fs.writeFileSync(c.file, before)
            createAuditLogger({ file: c.file, maxBytes: Buffer.byteLength(before + text(1)) - over, keep: 1 }, { platform: 'win32' }).write(row(1))
            assert.deepEqual(Object.keys(c.snap()), names, label)
            assert.equal(c.rows().filter((s) => s === JSON.stringify(row(1))).length, 1, label)
        }
    })

    // README〈位置、權限、大小〉：超出保留份數之舊檔於首次寫入後刪除；刪不掉者警告一次，下一次輪替後再試，紀錄照常寫入
    describe('調降保留份數後，舊檔刪不掉', () => {
        // 目前檔為空，故第一筆不輪替；locked 內之編號刪不掉，值為錯誤碼
        function mkPrune(name, { keep = 1, warnThrows = false } = {}) {
            const locked = new Map()
            const tried = []
            const warns = []
            const failAppend = { on: false }
            const c = mk(name, keep, { existing: 4 })
            fs.writeFileSync(c.file, '')
            const fsApi = {
                ...fs,
                appendFileSync(...ps) {
                    if (failAppend.on) throw Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' })
                    return fs.appendFileSync(...ps)
                },
                rmSync(p, o) {
                    const m = /\.(\d+)$/.exec(p)
                    if (m && Number(m[1]) > keep && fs.existsSync(p)) tried.push(Number(m[1]))
                    if (m && locked.has(Number(m[1]))) throw Object.assign(new Error(`${locked.get(Number(m[1]))}: cannot remove ${path.basename(p)}`), { code: locked.get(Number(m[1])) })
                    return fs.rmSync(p, o)
                },
            }
            const warn = (m) => {
                warns.push(m)
                if (warnThrows) throw new Error('warn boom')
            }
            const lg = createAuditLogger({ file: c.file, maxBytes: MAX, keep }, { fsApi, warn, platform: 'win32' })
            const names = () => fs.readdirSync(path.dirname(c.file)).sort().map((n) => n.replace('a.jsonl', ''))
            return { file: c.file, locked, tried, warns, failAppend, names, write: (n) => lg.write(row(n)), text: (s = '') => fs.readFileSync(c.file + s, 'utf8') }
        }

        it('A04 首次寫入時刪不掉 → 該筆照常寫入，其餘超出者照常刪除，警告一次且指明檔案與原因', () => {
            const c = mkPrune('prune-first')
            c.locked.set(2, 'EPERM')
            c.write(1)
            assert.equal(c.text(), text(1))
            assert.deepEqual(c.names(), ['', '.1', '.2'])
            assert.deepEqual(c.tried, [2, 3, 4])
            assert.equal(c.warns.length, 1)
            assert.ok(c.warns[0].startsWith('[audit] cannot remove old audit logs') && c.warns[0].includes(c.file) && c.warns[0].includes('EPERM: cannot remove a.jsonl.2'), c.warns[0])
        })

        it('A04 下一次輪替之前不再試；輪替後再試，仍刪不掉而原因相同者不重複警告；刪掉後不再清理', () => {
            const c = mkPrune('prune-retry')
            c.locked.set(2, 'EPERM')
            c.write(1)
            c.tried.length = 0
            c.write(2)
            assert.deepEqual([c.tried, c.text()], [[], text(1, 2)], '未輪替，不再試')
            c.write(3)
            assert.deepEqual([c.tried, c.text(), c.text('.1')], [[2], text(3), text(1, 2)], '輪替後再試，紀錄照常寫入')
            assert.equal(c.warns.length, 1, '原因相同，不重複警告')
            c.locked.clear()
            c.write(4)
            assert.deepEqual(c.names(), ['', '.1', '.2'], '未輪替，不再試')
            c.write(5)
            assert.deepEqual([c.names(), c.text(), c.text('.1')], [['', '.1'], text(5), text(3, 4)])
            fs.writeFileSync(`${c.file}.2`, 'later')
            for (const n of [6, 7, 8]) c.write(n)
            assert.equal(c.text('.2'), 'later', '已清理完成者不再清理')
            assert.equal(c.warns.length, 1)
        })

        it('A04 原因改變 → 再警告一次', () => {
            const c = mkPrune('prune-reason')
            c.locked.set(3, 'EPERM')
            c.write(1)
            c.locked.set(3, 'EBUSY')
            for (const n of [2, 3]) c.write(n)
            assert.deepEqual(c.warns.map((w) => /E[A-Z]+(?=:)/.exec(w)[0]), ['EPERM', 'EBUSY'])
        })

        it('A04 首次寫入即輪替而刪不掉 → 輪替與寫入照常完成', () => {
            const c = mkPrune('prune-rotate')
            fs.writeFileSync(c.file, text(100, 101))
            c.locked.set(4, 'EPERM')
            c.write(1)
            assert.deepEqual([c.names(), c.text(), c.text('.1')], [['', '.1', '.4'], text(1), text(100, 101)])
        })

        it('A04 警告輸出自己拋錯 → 不影響紀錄，亦不當成寫入失敗', () => {
            const c = mkPrune('prune-warn', { warnThrows: true })
            c.locked.set(2, 'EPERM')
            for (const n of [1, 2]) c.write(n)
            assert.deepEqual([c.text(), c.warns.length], [text(1, 2), 1])
        })

        it('A04 首次寫入失敗 → 尚不清理；寫入成功後才清理', () => {
            const c = mkPrune('prune-after')
            fs.rmSync(c.file)
            fs.mkdirSync(c.file) // 目前檔之位置為資料夾：寫不進去
            c.write(1)
            assert.deepEqual([c.tried, c.names()], [[], ['', '.1', '.2', '.3', '.4']])
            fs.rmdirSync(c.file)
            c.write(2)
            assert.deepEqual([c.names(), c.text()], [['', '.1'], '\n' + text(2)])
        })

        it('A04 輪替成功而緊接之寫入失敗 → 下一筆寫入成功後即再試清理，不等下一次輪替；之後不再試', () => {
            const c = mkPrune('prune-append')
            c.locked.set(2, 'EPERM')
            for (const n of [1, 2]) c.write(n)
            c.tried.length = 0
            c.failAppend.on = true
            c.write(3)
            assert.deepEqual([c.names(), c.text('.1'), c.tried], [['.1', '.2'], text(1, 2), []], '[前提] 已輪替，新紀錄寫不進去')
            c.write(4)
            assert.deepEqual(c.tried, [], '仍寫不進去，尚不清理')
            c.failAppend.on = false
            c.write(5)
            assert.deepEqual([c.tried, c.text()], [[2], '\n' + text(5)])
            c.write(6)
            assert.deepEqual(c.tried, [2], '已試過，下一次輪替之前不再試')
            c.locked.clear()
            c.write(7)
            assert.deepEqual([c.names(), c.text('.1')], [['', '.1'], '\n' + text(5, 6)], '輪替後再試而刪除')
        })

        it('A04 清理範圍為保留份數之後 100 個編號：第 100 個刪除，第 101 個不動', () => {
            const c = mkPrune('prune-range')
            for (const i of [101, 102]) fs.writeFileSync(`${c.file}.${i}`, 'old')
            c.write(1)
            assert.deepEqual([c.names(), c.warns], [['', '.1', '.102'], []])
        })
    })

    describe('POSIX 權限（以記錄用之 fs 替身，權限隨改名搬移）', () => {
        function mkMode(name, modes, { platform = 'linux', chmodFail = () => false } = {}) {
            const c = mk(name, 3, { existing: 2 })
            const at = new Map(Object.entries(modes).map(([n, m]) => [n, m]))
            const chmods = []
            const base = (p) => path.basename(p)
            const fsApi = {
                ...fs,
                statSync: (p) => ({ size: fs.statSync(p).size, mode: 0o100000 | (at.get(base(p)) ?? 0o600) }),
                renameSync(a, b) {
                    fs.renameSync(a, b)
                    at.set(base(b), at.get(base(a)) ?? 0o600)
                    at.delete(base(a))
                },
                chmodSync(p, m) {
                    chmods.push(base(p))
                    if (chmodFail(base(p))) throw eperm()
                    at.set(base(p), m)
                },
            }
            const lg = createAuditLogger({ file: c.file, maxBytes: MAX, keep: 3 }, { fsApi, warn: (m) => c.warns.push(m), platform })
            return { c, at, chmods, lg }
        }
        const WIDE = { 'a.jsonl': 0o644, 'a.jsonl.1': 0o640, 'a.jsonl.2': 0o604 }

        it('A04 首次寫入即輪替 → 改名而來之各舊檔皆收緊為 0600，只處理一次', () => {
            const { c, at, chmods, lg } = mkMode('mode-rotate', WIDE)
            lg.write(row(1))
            assert.deepEqual(Object.keys(c.snap()), ['a.jsonl', 'a.jsonl.1', 'a.jsonl.2', 'a.jsonl.3'], '[前提] 首次寫入即輪替')
            assert.deepEqual([1, 2, 3].map((i) => at.get(`a.jsonl.${i}`)), [0o600, 0o600, 0o600])
            assert.deepEqual(chmods, ['a.jsonl.1', 'a.jsonl.2', 'a.jsonl.3'], '新建之目前檔已是 0600，不必改')
            lg.write(row(2))
            assert.equal(chmods.length, 3)
        })

        it('A04 首次寫入未輪替 → 目前檔與既有之各舊檔皆收緊；已是 0600 者不動', () => {
            const { c, at, chmods, lg } = mkMode('mode-append', { ...WIDE, 'a.jsonl.1': 0o600 })
            fs.writeFileSync(c.file, '')
            lg.write(row(1))
            assert.deepEqual(chmods, ['a.jsonl', 'a.jsonl.2'])
            assert.deepEqual([at.get('a.jsonl'), at.get('a.jsonl.2')], [0o600, 0o600])
        })

        it('A04 群組與其他人之權限只要有任一個位元 → 收緊', () => {
            for (const bit of [0o040, 0o020, 0o010, 0o004, 0o002, 0o001]) {
                const { c, at, chmods, lg } = mkMode('mode-bit', { 'a.jsonl': 0o600 | bit })
                fs.writeFileSync(c.file, '')
                lg.write(row(1))
                assert.deepEqual([chmods, at.get('a.jsonl')], [['a.jsonl'], 0o600], `0${(0o600 | bit).toString(8)}`)
            }
        })

        it('A04 夾內名稱相近而非輪替檔者（.0、.-1）→ 不改其權限', () => {
            const { c, at, chmods, lg } = mkMode('mode-foreign', { 'a.jsonl.0': 0o644, 'a.jsonl.-1': 0o644 })
            for (const s of ['0', '-1']) fs.writeFileSync(`${c.file}.${s}`, text(600))
            lg.write(row(1))
            assert.deepEqual([chmods, at.get('a.jsonl.0'), at.get('a.jsonl.-1')], [[], 0o644, 0o644])
        })

        it('A04 其中一份無法收緊 → 其餘照常收緊，不警告、不影響寫入', () => {
            const { c, at, lg } = mkMode('mode-fail', WIDE, { chmodFail: (n) => n === 'a.jsonl.1' })
            lg.write(row(1))
            assert.deepEqual([1, 2, 3].map((i) => at.get(`a.jsonl.${i}`)), [0o644, 0o600, 0o600])
            assert.equal(fs.readFileSync(c.file, 'utf8'), text(1))
            assert.deepEqual(c.warns, [])
        })

        it('A04 Windows 不處理權限', () => {
            const { chmods, lg } = mkMode('mode-win', WIDE, { platform: 'win32' })
            lg.write(row(1))
            assert.deepEqual(chmods, [])
        })
    })
})
