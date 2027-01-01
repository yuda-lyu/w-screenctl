// unit：src/security.mjs（設定解析、迴路判定、權杖之產生與存檔、啟動輸出）；請求之驗證由 w-serv-gate 負責，見 api-security、api-permissions
// 每條斷言之 Rxx 對應 sgud/rule/rulebook.md 之 SEC-xx 規則。不綁 port、不碰使用者家目錄。

import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
    DEFAULT_HOST,
    isLoopbackHost,
    defaultTokenFile,
    persistToken,
    resolveSecurity,
    describeSecurity
} from '../src/security.mjs'

const fdTest = path.dirname(fileURLToPath(import.meta.url))
const fdTmp = path.join(fdTest, '_tmp', 'unit-security')

const TOK = 'unit-token-0123456789abcdef-QQ'
const TOK2 = 'unit-token-ZZZZZZZZZZZZZZZZZZZZ-2'

describe('unit-security', function() {

    before(() => fs.mkdirSync(fdTmp, { recursive: true }))
    after(() => fs.rmSync(fdTmp, { recursive: true, force: true }))

    describe('isLoopbackHost', () => {
        it('R01 迴路寫法 → true', () => {
            for (const h of ['127.0.0.1', '127.0.0.2', '127.255.255.254', 'localhost', 'LOCALHOST', '::1', '[::1]', '0:0:0:0:0:0:0:1', '::ffff:127.0.0.1']) {
                assert.equal(isLoopbackHost(h), true, h)
            }
        })
        it('R08 非迴路／認不得之寫法 → false（保守：須 token 才能啟動）', () => {
            for (const h of ['0.0.0.0', '::', '', ' ', '192.168.1.5', '10.0.0.1', '100.64.0.1', 'example.com', 'localhost.evil.com', '127.0.0.1.evil.com', '128.0.0.1', '::ffff:10.0.0.1', undefined, null, 127, '127.1']) {
                assert.equal(isLoopbackHost(h), false, String(h))
            }
        })
    })

    describe('defaultTokenFile', () => {
        it('R09 位於使用者家目錄 .w-screenctl 下，檔名含 port；非預設位址再含位址（同 port 不同位址之實例不共用同一檔）', () => {
            const home = () => '/home/u'
            assert.equal(defaultTokenFile(7000, undefined, home), path.join('/home/u', '.w-screenctl', 'token-7000'))
            assert.equal(defaultTokenFile(7000, '127.0.0.1', home), path.join('/home/u', '.w-screenctl', 'token-7000'))
            assert.equal(defaultTokenFile(7000, '::1', home), path.join('/home/u', '.w-screenctl', 'token-__1-7000'))
            assert.equal(defaultTokenFile(7000, 'localhost', home), path.join('/home/u', '.w-screenctl', 'token-localhost-7000'))
            assert.equal(defaultTokenFile(7000, '127.0.0.2', home), path.join('/home/u', '.w-screenctl', 'token-127.0.0.2-7000'))
            assert.notEqual(defaultTokenFile(7000, '::1', home), defaultTokenFile(7000, '127.0.0.1', home))
        })
        it('R09 resolveSecurity 依 host 選預設檔；預設檔可取代舊檔、明指之檔不可（persistReplace）', () => {
            assert.equal(resolveSecurity({ host: '::1' }, {}, { port: 7000 }).tokenFile, defaultTokenFile(7000, '::1'))
            assert.equal(resolveSecurity({}, {}, { port: 7000 }).persistReplace, true)
            assert.equal(resolveSecurity({ tokenFile: path.join(fdTmp, 'nofile.token') }, {}, { port: 7000 }).persistReplace, false)
        })
    })

    describe('resolveSecurity：預設值與優先序', () => {
        it('R01 全預設 → 127.0.0.1、迴路、自動產生 token（待寫入預設檔）、evaluate 關、不允許跨站來源', () => {
            const c = resolveSecurity({}, {}, { port: 7000 })
            assert.equal(DEFAULT_HOST, '127.0.0.1')
            assert.equal(c.host, '127.0.0.1')
            assert.equal(c.loopback, true)
            assert.equal(c.tokenSource, 'generated')
            assert.equal(c.persist, true)
            assert.ok(c.token.length >= 32)
            assert.equal(c.tokenFile, defaultTokenFile(7000))
            assert.equal(c.evaluate, false)
            assert.deepEqual(c.allowedOrigins, [])
            assert.equal(c.hostCheck, true)
            assert.deepEqual([...c.hostSet].sort(), ['127.0.0.1', '[::1]', 'localhost'])
        })

        it('R09 自動產生之 token 每次不同（隨機）、不寫檔（寫檔由呼叫端於啟動成功後執行）', () => {
            const f = path.join(fdTmp, 'nowrite.token')
            const a = resolveSecurity({ tokenFile: f }, {}, { port: 1 })
            const b = resolveSecurity({ tokenFile: f }, {}, { port: 1 })
            assert.notEqual(a.token, b.token)
            assert.equal(fs.existsSync(f), false)
            assert.equal(a.tokenFile, f)
        })

        it('R09 token 優先序：選項 > 環境變數 > 檔案 > 自動產生', () => {
            const f = path.join(fdTmp, 'prec.token')
            fs.writeFileSync(f, TOK2 + '\n')
            const env = { SCREENCTL_TOKEN: 'env-token-0123456789abcdef-E', SCREENCTL_TOKEN_FILE: f }
            assert.equal(resolveSecurity({ token: TOK }, env).token, TOK)
            assert.equal(resolveSecurity({ token: TOK }, env).tokenSource, 'option token')
            assert.equal(resolveSecurity({}, env).token, 'env-token-0123456789abcdef-E')
            assert.equal(resolveSecurity({}, { SCREENCTL_TOKEN_FILE: f }).token, TOK2)
            assert.equal(resolveSecurity({ tokenFile: f }, {}).token, TOK2)
            assert.equal(resolveSecurity({ tokenFile: f }, {}).persist, false)
            // 選項給 token 時 tokenFile 被忽略：不讀、不寫
            const r = resolveSecurity({ token: TOK, tokenFile: path.join(fdTmp, 'ignored.token') }, {})
            assert.equal(r.persist, false)
            assert.equal(r.tokenFile, null)
        })

        it('R11 tokenFile、auditLogFile 給了而無效 → 拒絕啟動，不改用環境變數，訊息固定且不含所給之值；未給、環境變數為空白者照常', () => {
            const f = path.join(fdTmp, 'given.token')
            fs.writeFileSync(f, TOK2 + '\n')
            const fAudit = path.join(fdTmp, 'given.jsonl')
            const env = { SCREENCTL_TOKEN_FILE: f, SCREENCTL_AUDIT_LOG_FILE: fAudit }
            const bads = [
                [5, 'be a non-empty string'],
                [true, 'be a non-empty string'],
                [{}, 'be a non-empty string'],
                [[], 'be a non-empty string'],
                [['given.token'], 'be a non-empty string'],
                [NaN, 'be a non-empty string'],
                [0, 'be a non-empty string'],
                [false, 'be a non-empty string'],
                [() => 'given.token', 'be a non-empty string'],
                ['', 'be a non-empty string'],
                ['   ', 'be a non-blank string'],
                ['SECRET\0b', 'not contain a NUL character'],
            ]
            for (const name of ['tokenFile', 'auditLogFile']) {
                for (const [v, must] of bads) {
                    assert.throws(() => resolveSecurity({ [name]: v }, env), { code: 'SCREENCTL_CONFIG', message: `refusing to start: invalid ${name}: must ${must}` }, `${name}=${JSON.stringify(v)}`)
                }
            }
            for (const v of [undefined, null]) {
                const c = resolveSecurity({ tokenFile: v, auditLogFile: v }, env)
                assert.deepEqual([c.token, c.tokenFile, c.audit.file], [TOK2, f, fAudit])
            }
            // 已由 token 選項或環境變數給權杖：tokenFile 不使用也不檢查；auditLogFile 不論紀錄是否關閉都檢查
            assert.equal(resolveSecurity({ token: TOK, tokenFile: 5 }, {}).token, TOK)
            assert.equal(resolveSecurity({ tokenFile: 5 }, { SCREENCTL_TOKEN: TOK }).token, TOK)
            assert.throws(() => resolveSecurity({ token: TOK, auditLog: false, auditLogFile: 5 }, {}), { code: 'SCREENCTL_CONFIG' })
            const blank = resolveSecurity({}, { SCREENCTL_TOKEN_FILE: '  ', SCREENCTL_AUDIT_LOG_FILE: '  ' }, { port: 7000 })
            assert.deepEqual([blank.tokenFile, path.basename(blank.audit.file)], [defaultTokenFile(7000), 'audit-7000.jsonl'])
        })

        it('R09 tokenFile 給相對路徑時轉為絕對路徑（啟動輸出才指得到實際檔案）', () => {
            const c = resolveSecurity({ tokenFile: './rel-path.token' }, {})
            assert.ok(path.isAbsolute(c.tokenFile), c.tokenFile)
            assert.equal(c.tokenFile, path.resolve('./rel-path.token'))
        })

        it('R09 token 檔：去除 UTF-8 BOM 與前後空白／換行', () => {
            const f = path.join(fdTmp, 'bom.token')
            fs.writeFileSync(f, '﻿' + TOK + '\r\n')
            assert.equal(resolveSecurity({ tokenFile: f }, {}).token, TOK)
        })

        it('R11 token 檔為空／內容不合規格／是資料夾 → 拒絕啟動（不自動覆寫）', () => {
            const fe = path.join(fdTmp, 'empty.token')
            fs.writeFileSync(fe, '  \n')
            assert.throws(() => resolveSecurity({ tokenFile: fe }, {}), /refusing to start.*empty/)
            const fb = path.join(fdTmp, 'bad.token')
            fs.writeFileSync(fb, 'short')
            assert.throws(() => resolveSecurity({ tokenFile: fb }, {}), /refusing to start.*token/)
            assert.equal(fs.readFileSync(fb, 'utf8'), 'short')
            assert.throws(() => resolveSecurity({ tokenFile: fdTmp }, {}), /refusing to start/)
        })

        it('R11 token 規格：< 16、內含空白／Tab／換行／NUL／DEL 等控制字元、中文、> 256 → 拒絕，且錯誤訊息不含 token', () => {
            const a = 'a'.repeat(16)
            const bads = [
                'a'.repeat(15),
                'a'.repeat(8) + ' ' + 'b'.repeat(8),
                a + '\t' + a,
                a + '\n' + a,
                a + '\0' + a,
                a + '\x7f' + a,
                a + '\x1b[31m' + a,
                '密碼密碼密碼密碼密碼密碼密碼密碼',
                a + '\u00a0' + a,
                'a'.repeat(257),
            ]
            for (const bad of bads) {
                assert.throws(() => resolveSecurity({ token: bad }, {}), (e) => e.code === 'SCREENCTL_CONFIG' && !e.message.includes(bad), JSON.stringify(bad))
            }
            assert.doesNotThrow(() => resolveSecurity({ token: 'a'.repeat(16) }, {}))
            assert.doesNotThrow(() => resolveSecurity({ token: 'a'.repeat(256) }, {}))
        })

        it('R11 無法用任何值停用驗證：false/null/空字串/空白/數字 → 視為未給，迴路改自動產生；非迴路拒絕', () => {
            for (const v of [false, null, undefined, '', '   ', 0, 1234567890123456]) {
                const c = resolveSecurity({ token: v }, {})
                assert.equal(c.tokenSource, 'generated', JSON.stringify(v))
                assert.ok(c.token.length >= 32)
                assert.throws(() => resolveSecurity({ token: v, host: '0.0.0.0' }, {}), /refusing to start/)
            }
            assert.throws(() => resolveSecurity({ host: '0.0.0.0' }, { SCREENCTL_TOKEN: '' }), /refusing to start/)
            assert.throws(() => resolveSecurity({ host: '0.0.0.0' }, { SCREENCTL_TOKEN: '   ', SCREENCTL_TOKEN_FILE: '' }), /refusing to start/)
        })

        it('R08 host 優先序：選項 > 環境變數 > 預設；非迴路無 token → 拒絕，附設定指引', () => {
            assert.equal(resolveSecurity({ host: 'localhost' }, { SCREENCTL_HOST: '0.0.0.0' }).host, 'localhost')
            assert.equal(resolveSecurity({}, { SCREENCTL_HOST: '127.0.0.2' }).host, '127.0.0.2')
            assert.equal(resolveSecurity({ host: '[::1]' }, {}).host, '::1')
            for (const h of ['0.0.0.0', '::', '192.168.1.5', 'myhost.lan']) {
                assert.throws(() => resolveSecurity({ host: h }, {}), (e) => {
                    return e.code === 'SCREENCTL_CONFIG' && e.message.startsWith('refusing to start: invalid host: must be a loopback address when no token is provided.\n') && /SCREENCTL_TOKEN/.test(e.message) && !e.message.includes(h)
                })
            }
            for (const host of [undefined, null, '', ' ']) {
                assert.throws(() => resolveSecurity({ host }, { SCREENCTL_HOST: '0.0.0.0' }), (e) => e.message.startsWith('refusing to start: invalid SCREENCTL_HOST: must be a loopback address when no token is provided.\n') && !e.message.includes('0.0.0.0'))
            }
        })

        it('R08 非迴路 + 明給 token → 允許；Host 檢查預設不啟用，設 allowedHosts 才啟用', () => {
            const a = resolveSecurity({ host: '0.0.0.0', token: TOK }, {})
            assert.equal(a.loopback, false)
            assert.equal(a.hostCheck, false)
            const b = resolveSecurity({ host: '0.0.0.0', token: TOK, allowedHosts: ['Screenctl.Lan:7000'] }, {})
            assert.equal(b.hostCheck, true)
            assert.deepEqual([...b.hostSet], ['screenctl.lan'])
        })

        it('R08 非迴路 + 已存在之 token 檔 → 允許；token 檔不存在 → 拒絕（不得以自動產生蒙混）', () => {
            const f = path.join(fdTmp, 'nonloop.token')
            fs.writeFileSync(f, TOK)
            assert.equal(resolveSecurity({ host: '0.0.0.0', tokenFile: f }, {}).token, TOK)
            fs.rmSync(f)
            assert.throws(() => resolveSecurity({ host: '0.0.0.0', tokenFile: f }, {}), /refusing to start/)
        })

        it('R07 enableEvaluate：預設 false；選項 > 環境變數；字串開關；不認得之值 → 拒絕', () => {
            assert.equal(resolveSecurity({}, {}).evaluate, false)
            assert.equal(resolveSecurity({ enableEvaluate: true }, {}).evaluate, true)
            assert.equal(resolveSecurity({}, { SCREENCTL_ENABLE_EVALUATE: '1' }).evaluate, true)
            assert.equal(resolveSecurity({}, { SCREENCTL_ENABLE_EVALUATE: 'TRUE' }).evaluate, true)
            assert.equal(resolveSecurity({}, { SCREENCTL_ENABLE_EVALUATE: '0' }).evaluate, false)
            assert.equal(resolveSecurity({ enableEvaluate: false }, { SCREENCTL_ENABLE_EVALUATE: '1' }).evaluate, false)
            assert.equal(resolveSecurity({ enableEvaluate: true }, { SCREENCTL_ENABLE_EVALUATE: '0' }).evaluate, true)
            assert.throws(() => resolveSecurity({}, { SCREENCTL_ENABLE_EVALUATE: 'maybe' }), /refusing to start/)
        })

        it('R10 allowedOrigins：陣列或逗號字串；正規化（小寫、去尾斜線）；選項 > 環境變數', () => {
            const c = resolveSecurity({ allowedOrigins: [' HTTPS://Dev.Example/ ', 'http://localhost:3000', 'http://localhost:3000'] }, {})
            assert.deepEqual(c.allowedOrigins, ['https://dev.example', 'http://localhost:3000'])
            assert.deepEqual(resolveSecurity({}, { SCREENCTL_ALLOWED_ORIGINS: 'https://a.example, https://b.example:8443' }).allowedOrigins, ['https://a.example', 'https://b.example:8443'])
            assert.deepEqual(resolveSecurity({ allowedOrigins: [] }, { SCREENCTL_ALLOWED_ORIGINS: 'https://a.example' }).allowedOrigins, [])
        })

        it('R05/R06 白名單去重：保留首次出現之次序；處理量隨條數等比增加，不是平方', () => {
            const cases = [
                ['allowedOrigins', ['https://b.example', 'HTTPS://A.example/', 'https://b.example:443', 'https://a.example', 'https://c.example'], ['https://b.example', 'https://a.example', 'https://c.example'], (i) => `https://h${i}.example`],
                ['allowedHosts', ['b.example', 'A.example', 'b.example:8080', 'a.example', 'c.example'], ['b.example', 'a.example', 'c.example'], (i) => `h${i}.example`],
            ]
            for (const [key, given, want, gen] of cases) {
                assert.deepEqual(resolveSecurity({ [key]: given }, {})[key], want, key)
                const n = 500
                const list = Array.from({ length: n }, (_, i) => gen(i))
                // 累計陣列內建搜尋所走訪之元素數（不以耗時判定）
                let walked = 0
                const orig = {}
                for (const name of ['includes', 'indexOf', 'find', 'findIndex', 'some', 'filter']) {
                    orig[name] = Array.prototype[name]
                    // eslint-disable-next-line no-extend-native -- 只於下一個同步呼叫期間換成計數之替身，finally 還原
                    Array.prototype[name] = function(...args) {
                        walked += this.length
                        return orig[name].apply(this, args)
                    }
                }
                let got
                try {
                    got = resolveSecurity({ [key]: list }, {})[key]
                }
                finally {
                    Object.assign(Array.prototype, orig)
                }
                assert.deepEqual(got, list, key)
                assert.ok(walked < 20 * n, `${key}：${n} 條共走訪 ${walked} 個元素`)
            }
        })

        it('R10 allowedOrigins 含 * / null / 萬用字元 / 非 http(s) / 含路徑（含多個尾斜線）→ 拒絕啟動', () => {
            for (const bad of ['*', 'null', 'https://*.example.com', 'ftp://a.example', 'a.example', 'https://a.example/path', 'https://a.example//', 'https://a.example////', 'https://a.example/?x=1', 'https://', 'https://a b']) {
                assert.throws(() => resolveSecurity({ allowedOrigins: [bad] }, {}), /refusing to start.*origin/i, bad)
            }
        })

        it('R10 allowedOrigins 正規化成瀏覽器送出之 Origin 表示法：去預設 port、去前導零、IPv4 簡寫展開、IPv6 縮寫；無效 IPv6／超界 port 拒絕', () => {
            const norm = (x) => resolveSecurity({ allowedOrigins: [x] }, {}).allowedOrigins[0]
            assert.equal(norm('https://dev.example:443'), 'https://dev.example')
            assert.equal(norm('http://dev.example:80'), 'http://dev.example')
            assert.equal(norm('http://localhost:03000'), 'http://localhost:3000')
            assert.equal(norm('https://dev.example:8443'), 'https://dev.example:8443')
            assert.equal(norm('http://127.1:3000'), 'http://127.0.0.1:3000')
            assert.equal(norm('http://[0:0:0:0:0:0:0:1]:3000'), 'http://[::1]:3000')
            assert.equal(norm('HTTPS://Dev.Example/'), 'https://dev.example')
            for (const bad of ['http://[.]', 'http://[:::]', 'https://dev.example:99999', 'https://dev.example:65536', 'http://[::1', 'http://[1:2:3:4:5:6:7:8:9]']) {
                assert.throws(() => resolveSecurity({ allowedOrigins: [bad] }, {}), /refusing to start.*origin/i, bad)
            }
        })

        it('R10/R06 清單設定之元素型別錯誤 → 拒絕啟動（不默默丟棄；錯的高順位設定不可使環境變數之限制失效）', () => {
            for (const bad of [[false], [null], [123], [{}], ['https://a.example', 5], 123, true, {}]) {
                assert.throws(() => resolveSecurity({ allowedOrigins: bad }, {}), /refusing to start/, JSON.stringify(bad))
                assert.throws(() => resolveSecurity({ allowedHosts: bad }, {}), /refusing to start/, JSON.stringify(bad))
            }
            assert.throws(() => resolveSecurity({ host: '0.0.0.0', token: TOK, allowedHosts: [false] }, { SCREENCTL_ALLOWED_HOSTS: 'proxy.example' }), /refusing to start/)
        })

        it('R06 allowedHosts 格式錯 → 拒絕啟動；綁 127.0.0.2 時該位址自動加入白名單', () => {
            assert.throws(() => resolveSecurity({ allowedHosts: ['bad host'] }, {}), /refusing to start/)
            for (const bad of ['[.]', '[:::]', 'proxy.lan:99999', 'proxy.lan:65536', 'a@b', 'proxy.lan/x', '[::1']) {
                assert.throws(() => resolveSecurity({ allowedHosts: [bad] }, {}), /refusing to start/, bad)
            }
            const c = resolveSecurity({ host: '127.0.0.2', allowedHosts: 'proxy.lan' }, {})
            assert.deepEqual([...c.hostSet].sort(), ['127.0.0.1', '127.0.0.2', '[::1]', 'localhost', 'proxy.lan'])
            assert.deepEqual(resolveSecurity({ allowedHosts: ['Proxy.Lan:7000', '[0:0:0:0:0:0:0:1]'] }, {}).allowedHosts, ['proxy.lan', '[::1]'])
        })

        it('R05/R06 allowedOrigins、allowedHosts 之拒啟訊息：指出來源之名稱與位置、寫明應為何種，不含所給之值', () => {
            const ORIGIN = 'must be an origin (scheme://host[:port]; "*" and "null" are not allowed)'
            const HOST = 'must be a host name (IPv6 in brackets)'
            const LIST = 'must be an array of strings or a comma separated string'
            const STR = 'must be a string'
            const cases = [
                // 陣列、逗號字串：位置自 0 起，空白元素亦計入
                [{ allowedOrigins: ['https://a.example', '*'] }, {}, `allowedOrigins[1]: ${ORIGIN}`],
                [{ allowedOrigins: 'https://a.example, ,given-value' }, {}, `allowedOrigins[2]: ${ORIGIN}`],
                [{ allowedOrigins: ['', 'https://a.example:99999'] }, {}, `allowedOrigins[1]: ${ORIGIN}`],
                [{ allowedHosts: ['proxy.lan', 'given value'] }, {}, `allowedHosts[1]: ${HOST}`],
                [{ allowedHosts: ',[:::]' }, {}, `allowedHosts[1]: ${HOST}`],
                // 型別：先於格式判定
                [{ allowedOrigins: ['*', 5] }, {}, `allowedOrigins[1]: ${STR}`],
                [{ allowedHosts: new Array(1) }, {}, `allowedHosts[0]: ${STR}`],
                [{ allowedOrigins: 123 }, {}, `allowedOrigins: ${LIST}`],
                [{ allowedHosts: { x: 1 } }, {}, `allowedHosts: ${LIST}`],
                // 值來自環境變數者，名稱為環境變數名
                [{}, { SCREENCTL_ALLOWED_ORIGINS: 'https://a.example,null' }, `SCREENCTL_ALLOWED_ORIGINS[1]: ${ORIGIN}`],
                [{ allowedHosts: '' }, { SCREENCTL_ALLOWED_HOSTS: 'given value' }, `SCREENCTL_ALLOWED_HOSTS[0]: ${HOST}`],
            ]
            for (const [opt, env, message] of cases) {
                assert.throws(() => resolveSecurity({ token: TOK, ...opt }, env), { code: 'SCREENCTL_CONFIG', message: `refusing to start: invalid ${message}` })
            }
        })

        it('R05/R06 allowedOrigins、allowedHosts：未給與空字串、純空白 → 改用環境變數；空陣列 → 不追加，不看環境變數', () => {
            const env = { SCREENCTL_ALLOWED_ORIGINS: 'https://env.example', SCREENCTL_ALLOWED_HOSTS: 'env.example' }
            const got = (v, e = env) => {
                const c = resolveSecurity({ token: TOK, allowedOrigins: v, allowedHosts: v }, e)
                return [c.allowedOrigins, c.allowedHosts, c.hostSet.has('env.example')]
            }
            // 元素皆為空白之陣列亦視為未給（命令列之 --allow-host ""、--allow-origin "" 即為 ['']）
            for (const v of [undefined, null, '', ' ', ' \t\r\n ', ',', ' , ', [''], [' ', '']]) {
                assert.deepEqual(got(v), [['https://env.example'], ['env.example'], true], JSON.stringify(v))
                assert.deepEqual(got(v, {}), [[], [], false], `無環境變數 ${JSON.stringify(v)}`)
            }
            assert.deepEqual(got([]), [[], [], false])
            // 有元素者照選項，其中之空白元素略過，不併入環境變數
            const part = resolveSecurity({ token: TOK, allowedOrigins: ['', 'https://opt.example'], allowedHosts: ',opt.example' }, env)
            assert.deepEqual([part.allowedOrigins, part.allowedHosts], [['https://opt.example'], ['opt.example']])
            const own = resolveSecurity({ token: TOK, allowedOrigins: 'https://opt.example', allowedHosts: 'opt.example' }, env)
            assert.deepEqual([own.allowedOrigins, own.allowedHosts], [['https://opt.example'], ['opt.example']])
            // 兩者各自判定，不互相影響
            const mixed = resolveSecurity({ token: TOK, allowedOrigins: '', allowedHosts: [] }, env)
            assert.deepEqual([mixed.allowedOrigins, mixed.allowedHosts], [['https://env.example'], []])
            const mixed2 = resolveSecurity({ token: TOK, allowedOrigins: [], allowedHosts: '' }, env)
            assert.deepEqual([mixed2.allowedOrigins, mixed2.allowedHosts], [[], ['env.example']])
        })

        it('CFG-04 opt 給了而非一般物件 → 拒絕啟動，訊息固定且不含所給之值；undefined、null 視為未給；無原型之物件照收', () => {
            const REFUSED = { code: 'SCREENCTL_CONFIG', message: 'refusing to start: invalid opt: must be a readable object' }
            class Opt {}
            const revoked = Proxy.revocable({}, {})
            revoked.revoke()
            for (const v of [[], ['SECRET'], 'SECRET', '', 0, 5, true, false, () => {}, new Date(), new Map([['host', '0.0.0.0']]), new Opt(), Symbol('s'), revoked.proxy]) {
                assert.throws(() => resolveSecurity(v, {}), REFUSED, typeof v)
            }
            for (const v of [undefined, null, {}, Object.assign(Object.create(null), { port: 7000 })]) assert.equal(resolveSecurity(v, {}).host, DEFAULT_HOST)
            assert.doesNotThrow(() => resolveSecurity(undefined, undefined))
        })

        it('R11 token 檔讀取失敗之訊息：憑證遮蔽，路徑與系統之錯誤文字照留', () => {
            const real = fs.readFileSync
            const f = path.join(fdTmp, 'plain.token')
            fs.writeFileSync(f, TOK)
            const failWith = (message) => {
                fs.readFileSync = () => {
                    throw Object.assign(new Error(message), { code: 'EACCES' })
                }
                try {
                    resolveSecurity({ tokenFile: f }, {})
                }
                catch (err) {
                    return err
                }
                finally {
                    fs.readFileSync = real
                }
                return assert.fail('預期拒絕啟動')
            }
            const a = failWith(`EACCES: permission denied, open '${f}'`)
            assert.deepEqual([a.code, a.message], ['SCREENCTL_CONFIG', `refusing to start: cannot read token file "${f}": EACCES: permission denied, open '${f}'`])
            const b = failWith('cannot reach https://user1:Zq7hunter2@h.example/x')
            assert.ok(!b.message.includes('Zq7hunter2'), b.message)
            assert.match(b.message, /cannot read token file ".*": cannot reach https:\/\/.*h\.example\/x$/)
            assert.match(failWith('').message, /: unknown error$/)
        })
    })

    describe('persistToken', () => {
        it('R09 寫入 token + 換行；覆寫既有檔；建立不存在之目錄', () => {
            const f = path.join(fdTmp, 'sub', 'dir', 'p.token')
            persistToken(f, TOK)
            assert.equal(fs.readFileSync(f, 'utf8'), TOK + '\n')
            persistToken(f, TOK2)
            assert.equal(fs.readFileSync(f, 'utf8'), TOK2 + '\n')
        })
        it('R09 POSIX：目錄 0700、檔案 0600（即使舊檔為 0644）', function() {
            if (process.platform === 'win32') this.skip()
            const f = path.join(fdTmp, 'perm', 'p.token')
            fs.mkdirSync(path.dirname(f), { recursive: true })
            fs.writeFileSync(f, 'old', { mode: 0o644 })
            persistToken(f, TOK)
            assert.equal(fs.statSync(f).mode & 0o777, 0o600)
        })

        const leftovers = (dir) => fs.readdirSync(dir).filter((n) => n.endsWith('.tmp'))
        // 檔案系統替身：writeFileSync 寫到一半（先寫部分內容）再丟 ENOSPC
        const fsHalfWrite = (target) => ({
            ...fs,
            writeFileSync(p, data, opt) {
                if (String(p) === target || String(p).endsWith('.tmp')) {
                    fs.writeFileSync(p, 'part', opt)
                    throw Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' })
                }
                return fs.writeFileSync(p, data, opt)
            },
        })

        // 檔名一段至多 255 字元：目標檔名本身可用者，暫存檔名不得因另加後綴而超出；暫存檔在同一夾，供改名就位
        it('R09 目標檔名接近一段之上限（240 字元）仍可寫入；暫存檔與目標同夾、名稱逐次不同', () => {
            const d = path.join(fdTmp, 'long')
            const f = path.join(d, 't'.repeat(240))
            const tmps = []
            const spy = {
                ...fs,
                writeFileSync(p, data, opt) {
                    tmps.push(String(p))
                    return fs.writeFileSync(p, data, opt)
                },
            }
            for (const [tok, replace] of [[TOK, false], [TOK2, true]]) {
                persistToken(f, tok, { replace, fsApi: spy })
                assert.equal(fs.readFileSync(f, 'utf8'), tok + '\n')
            }
            assert.deepEqual(fs.readdirSync(d), ['t'.repeat(240)])
            assert.equal(tmps.length, 2)
            assert.notEqual(tmps[0], tmps[1])
            for (const p of tmps) {
                assert.equal(path.dirname(p), d)
                assert.match(path.basename(p), new RegExp(`^\\.t+\\.?${process.pid}\\..+\\.tmp$`))
            }
        })

        it('R09 取代模式：寫入失敗（磁碟滿）時舊 token 檔原封不動、不留半寫入之暫存檔', () => {
            const d = path.join(fdTmp, 'atomic-replace')
            const f = path.join(d, 'old.token')
            fs.mkdirSync(d, { recursive: true })
            fs.writeFileSync(f, TOK + '\n')
            assert.throws(() => persistToken(f, TOK2, { replace: true, fsApi: fsHalfWrite(f) }), /ENOSPC/)
            assert.equal(fs.readFileSync(f, 'utf8'), TOK + '\n')
            assert.deepEqual(leftovers(d), [])
        })

        it('R09 取代模式：目標位置不可被取代（資料夾）→ 丟錯，暫存檔清除', () => {
            const d = path.join(fdTmp, 'atomic-replace2')
            const f = path.join(d, 'is-a-dir')
            fs.mkdirSync(f, { recursive: true })
            assert.throws(() => persistToken(f, TOK))
            assert.deepEqual(leftovers(d), [])
            assert.ok(fs.statSync(f).isDirectory())
        })

        it('R09 新建模式（使用者明指之檔）：目標已存在（例如另一實例搶先寫入）→ EEXIST，絕不覆寫，不留暫存檔', () => {
            const d = path.join(fdTmp, 'create-only')
            const f = path.join(d, 'shared.token')
            fs.mkdirSync(d, { recursive: true })
            fs.writeFileSync(f, TOK + '\n')
            assert.throws(() => persistToken(f, TOK2, { replace: false }), (e) => e.code === 'EEXIST')
            assert.equal(fs.readFileSync(f, 'utf8'), TOK + '\n')
            assert.deepEqual(leftovers(d), [])
        })

        it('R09 兩個實例同時解析同一個尚不存在之 tokenFile：先寫者得檔，後寫者 EEXIST（不會互相覆寫成各持不同 token）', () => {
            const f = path.join(fdTmp, 'race', 'shared.token')
            const a = resolveSecurity({ tokenFile: f }, {}, { port: 1 })
            const b = resolveSecurity({ tokenFile: f }, {}, { port: 2 })
            assert.notEqual(a.token, b.token)
            persistToken(a.tokenFile, a.token, { replace: a.persistReplace })
            assert.throws(() => persistToken(b.tokenFile, b.token, { replace: b.persistReplace }), (e) => e.code === 'EEXIST')
            assert.equal(fs.readFileSync(f, 'utf8').trim(), a.token)
        })

        it('R09 新建模式、檔案系統不支援硬連結時退回獨佔寫入；寫到一半失敗會清掉自己建出之半檔', () => {
            const d = path.join(fdTmp, 'nolink')
            fs.mkdirSync(d, { recursive: true })
            const noLink = {
                ...fs,
                linkSync() {
                    throw Object.assign(new Error('EPERM'), { code: 'EPERM' })
                }
            }
            const f = path.join(d, 'a.token')
            persistToken(f, TOK, { replace: false, fsApi: noLink })
            assert.equal(fs.readFileSync(f, 'utf8'), TOK + '\n')
            assert.throws(() => persistToken(f, TOK2, { replace: false, fsApi: noLink }), (e) => e.code === 'EEXIST')
            assert.equal(fs.readFileSync(f, 'utf8'), TOK + '\n')
            // 第二段：退回路徑本身寫入失敗
            const f2 = path.join(d, 'b.token')
            const failFallback = {
                ...fs,
                linkSync() {
                    throw Object.assign(new Error('EPERM'), { code: 'EPERM' })
                },
                writeFileSync(p, data, opt) {
                    if (String(p) === f2) {
                        fs.writeFileSync(p, 'part', opt)
                        throw Object.assign(new Error('ENOSPC'), { code: 'ENOSPC' })
                    }
                    return fs.writeFileSync(p, data, opt)
                },
            }
            assert.throws(() => persistToken(f2, TOK, { replace: false, fsApi: failFallback }), /ENOSPC/)
            assert.equal(fs.existsSync(f2), false, '半檔應被清除')
            assert.deepEqual(leftovers(d), [])
        })
    })

    describe('describeSecurity', () => {
        it('R09 輸出不含 token 全文（自動產生、選項、環境變數、檔案四種來源）', () => {
            const f = path.join(fdTmp, 'desc.token')
            fs.writeFileSync(f, TOK2)
            const cfgs = [
                resolveSecurity({}, {}, { port: 7000 }),
                resolveSecurity({ token: TOK }, {}),
                resolveSecurity({}, { SCREENCTL_TOKEN: TOK }),
                resolveSecurity({ tokenFile: f }, {}),
            ]
            for (const c of cfgs) {
                const { info, warn } = describeSecurity(c)
                const all = [...info, ...warn].join('\n')
                assert.ok(!all.includes(c.token), c.tokenSource)
                assert.ok(info[0].includes('127.0.0.1'))
            }
            assert.ok(describeSecurity(cfgs[0]).info.join('\n').includes(cfgs[0].tokenFile))
        })
        it('R08／R07 非迴路與 evaluate 開啟時印出警告', () => {
            const { warn } = describeSecurity(resolveSecurity({ host: '0.0.0.0', token: TOK, enableEvaluate: true }, {}))
            const all = warn.join('\n')
            assert.match(all, /non-loopback/)
            assert.match(all, /evaluate/i)
            assert.match(all, /Host header is not checked/)
            assert.equal(describeSecurity(resolveSecurity({ token: TOK }, {})).warn.length, 0)
        })
    })
})
