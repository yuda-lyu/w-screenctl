// chromium 殼（規則帳本 PLG-05、PLG-07、PLG-09）：以假之 chrome 物件驗所下之除錯指令與事件之處理，不啟動瀏覽器
//
// 殼匯出後與核心在同一層，匯入路徑寫 `./`，故自匯出之資料夾載入，亦即驗匯出後之檔案確可載入。
// 臨時檔：test/_tmp/unit-pluginDriver/（after 刪除）
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import exportPlugin from '../src/exportPlugin.mjs'

const TMP = path.resolve('test/_tmp/unit-pluginDriver')
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

const genEvent = () => {
    const fns = []
    return { addListener: (f) => fns.push(f), fire: (...a) => fns.map((f) => f(...a)) }
}

// 假之 chrome：sendCommand 之回覆取自 answers[方法]，可為函數；每次呼叫記於 log
function genChrome() {
    const c = { log: [], answers: {}, tabs_: new Map([[7, { id: 7, windowId: 3 }]]), isFileOk: false, attachFails: null }
    c.chrome = {
        debugger: {
            onEvent: genEvent(),
            onDetach: genEvent(),
            attach: async (target, version) => {
                c.log.push(['attach', target.tabId, version])
                if (c.attachFails) throw c.attachFails
            },
            detach: async (target) => {
                c.log.push(['detach', target.tabId])
                await sleep(5)
                c.log.push(['detached', target.tabId])
                if (c.detachFails) throw new Error('not attached')
            },
            sendCommand: async (target, method, params) => {
                c.log.push([method, params, target.tabId])
                const a = c.answers[method]
                return typeof a === 'function' ? a(params) : a || {}
            },
        },
        tabs: {
            get: async (id) => {
                if (!c.tabs_.has(id)) throw new Error('No tab with id')
                return c.tabs_.get(id)
            },
            create: async (o) => {
                c.log.push(['tabs.create', o])
                return { id: 99 }
            },
            remove: async (id) => {
                c.log.push(['tabs.remove', id])
            },
        },
        runtime: { getPlatformInfo: async () => ({ os: 'linux' }) },
        extension: { isAllowedFileSchemeAccess: async () => c.isFileOk },
    }
    c.fire = (method, params, tabId = 7, source = {}) => c.chrome.debugger.onEvent.fire({ tabId, ...source }, method, params)
    c.of = (method) => c.log.filter((e) => e[0] === method).map((e) => e[1])
    c.answers['Target.getTargetInfo'] = { targetInfo: { title: '' } }
    c.answers['Page.getFrameTree'] = { frameTree: { frame: { id: 'F', loaderId: 'L0', url: 'https://example.com/a', urlFragment: '#b' } } }
    return c
}
const commit = (c, loaderId, url = 'https://example.com/n', o = {}) => c.fire('Page.frameNavigated', { frame: { id: 'F', loaderId, url, ...o } })
const MOUSE = { type: 'move', x: 1, y: 2, button: 'left', buttons: 1, clickCount: 0, modifiers: 0 }

describe('unit-pluginDriver：chromium 殼', () => {

    let fd
    let nLoad = 0
    let c
    let driver
    let brands
    const globals = {}

    // 殼於載入時即登記事件之監聽，故每案各載入一份
    const load = async () => {
        c = genChrome()
        globalThis.chrome = c.chrome
        nLoad += 1
        const { default: createDriver } = await import(`${pathToFileURL(path.join(fd, 'driver.js'))}?n=${nLoad}`)
        driver = createDriver()
        return createDriver
    }
    const attach = async () => {
        await load()
        await driver.attach(7)
        c.log.length = 0
    }

    before(async () => {
        fs.rmSync(TMP, { recursive: true, force: true })
        const r = await exportPlugin(path.join(TMP, 'ext'), { browser: 'chrome' })
        assert.equal(r.error, undefined)
        fd = r.success
        globals.navigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator')
        Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { userAgentData: { getHighEntropyValues: async () => ({ fullVersionList: brands }) } } })
    })
    beforeEach(() => {
        brands = [{ brand: 'Chromium', version: '140.0.1.2' }, { brand: 'Google Chrome', version: '140.0.1.3' }]
    })
    after(() => {
        Object.defineProperty(globalThis, 'navigator', globals.navigator)
        delete globalThis.chrome
        fs.rmSync(TMP, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 })
    })

    describe('附掛 PLG-05', () => {

        it('PLG-05 附掛：除錯協定 1.3，先問是否已崩潰，開啟頁面事件與焦點模擬；失敗者解除並交還原錯誤', async () => {
            await load()
            await driver.attach(7)
            assert.deepEqual(c.log.map((e) => e[0]), ['attach', 'Inspector.enable', 'Page.enable', 'Emulation.setFocusEmulationEnabled', 'Page.getFrameTree'])
            assert.deepEqual([c.log[0], c.of('Emulation.setFocusEmulationEnabled')[0]], [['attach', 7, '1.3'], { enabled: true }])
            assert.equal((await driver.info()).url, 'https://example.com/a#b')

            await load()
            c.attachFails = new Error('Cannot access a chrome:// URL')
            c.answers['Page.enable'] = () => {
                throw new Error('not attached')
            }
            await assert.rejects(driver.attach(7), { message: 'Cannot access a chrome:// URL' })
            assert.deepEqual(c.log.slice(-2), [['detach', 7], ['detached', 7]], '解除完成後才回報失敗')
        })

        it('PLG-05 附掛後之各步任一失敗即為附掛失敗，其後各步不下；網址沒有片段者照原樣', async () => {
            const steps = ['Inspector.enable', 'Page.enable', 'Emulation.setFocusEmulationEnabled', 'Page.getFrameTree']
            for (const [i, name] of steps.entries()) {
                await load()
                c.answers[name] = () => {
                    throw new Error(`no ${name}`)
                }
                await assert.rejects(driver.attach(7), { message: `no ${name}` })
                assert.deepEqual(c.log.map((e) => e[0]), ['attach', ...steps.slice(0, i + 1), 'detach', 'detached'])
            }
            await load()
            c.answers['Page.getFrameTree'] = { frameTree: { frame: { id: 'F', loaderId: 'L0', url: 'https://example.com/a' } } }
            await driver.attach(7)
            assert.equal((await driver.info()).url, 'https://example.com/a')
        })

        it('PLG-05 解除後：完成才交還，其後該分頁之事件不再處理；瀏覽器中止附掛者亦同', async () => {
            const lost = []
            await attach()
            driver.onLost((r) => lost.push(r))
            await driver.detach()
            assert.deepEqual(c.log, [['detach', 7], ['detached', 7]])
            c.fire('Inspector.targetCrashed')
            assert.deepEqual(lost, [])
            await attach()
            driver.onLost((r) => lost.push(r))
            c.chrome.debugger.onDetach.fire({ tabId: 7 }, 'canceled_by_user')
            c.fire('Inspector.targetCrashed')
            assert.deepEqual(lost, ['cancelled'])
        })

        it('PLG-05 附帶之指令（解除、取消拖放、回答對話框、關閉畫面串流）失敗者不影響操作，亦不成為未處理之拒絕', async () => {
            const errs = []
            const onErr = (e) => errs.push(e.message)
            const others = process.listeners('unhandledRejection')
            process.removeAllListeners('unhandledRejection')
            process.on('unhandledRejection', onErr)
            try {
                await attach()
                const calls = []
                for (const name of ['Input.cancelDragging', 'Page.handleJavaScriptDialog', 'Page.stopScreencast']) {
                    c.answers[name] = async () => {
                        calls.push(name)
                        throw new Error(name)
                    }
                }
                c.fire('Input.dragIntercepted', { data: {} })
                c.fire('Page.javascriptDialogOpening', { type: 'alert' })
                await driver.wheel({ x: 1, y: 2, dx: 3, dy: 4, modifiers: 0 })
                c.chrome.tabs.remove = async () => {
                    calls.push('tabs.remove')
                    throw new Error('tabs.remove')
                }
                await driver.closeTab(99)
                c.detachFails = true
                await driver.detach()
                await sleep(5)
                assert.deepEqual(calls, ['Input.cancelDragging', 'Page.handleJavaScriptDialog', 'Page.stopScreencast', 'tabs.remove'])
                assert.deepEqual(errs, [])
            }
            finally {
                process.removeListener('unhandledRejection', onErr)
                for (const f of others) process.on('unhandledRejection', f)
            }
        })

        it('PLG-05 背景程式重新啟動而先前之附掛仍在 → 沿用', async () => {
            await load()
            c.attachFails = new Error('Another debugger is already attached')
            await driver.attach(7)
            assert.equal((await driver.info()).url, 'https://example.com/a#b')
        })

        it('PLG-05 瀏覽器名稱：依品牌判定 chrome、edge、chromium；版本取該品牌者；標題取自除錯協定', async () => {
            await attach()
            c.answers['Target.getTargetInfo'] = { targetInfo: { title: 'hello' } }
            assert.deepEqual(await driver.info(), { browser: 'chrome', version: '140.0.1.3', platform: 'linux', input: 'native', isFileOk: false, url: 'https://example.com/a#b', title: 'hello' })
            brands = [{ brand: 'Chromium', version: '1.0' }, { brand: 'Microsoft Edge', version: '2.0' }]
            c.isFileOk = true
            const edge = await driver.info()
            assert.deepEqual([edge.browser, edge.version, edge.isFileOk], ['edge', '2.0', true])
            brands = [{ brand: 'Chromium', version: '1.0' }]
            assert.equal((await driver.info()).browser, 'chromium')
            brands = []
            assert.deepEqual([(await driver.info()).browser, (await driver.info()).version], ['chromium', 'unknown'])
        })

        it('PLG-05 附掛中止之原因：使用者按取消、分頁關閉、進入不能控制之頁面、崩潰；其他分頁與內嵌目標之事件不理', async () => {
            const lost = []
            const begin = async () => {
                await attach()
                driver.onLost((r) => lost.push(r))
            }
            await begin()
            c.chrome.debugger.onDetach.fire({ tabId: 8 }, 'target_closed')
            c.fire('Inspector.targetCrashed', {}, 8)
            c.fire('Inspector.targetCrashed', {}, 7, { sessionId: 'child' })
            assert.deepEqual(lost, [])
            c.chrome.debugger.onDetach.fire({ tabId: 7 }, 'canceled_by_user')
            await sleep(1)
            await begin()
            c.tabs_.delete(7)
            c.chrome.debugger.onDetach.fire({ tabId: 7 }, 'target_closed')
            await sleep(1)
            await begin()
            c.chrome.debugger.onDetach.fire({ tabId: 7 }, 'target_closed')
            await sleep(1)
            await begin()
            c.fire('Inspector.targetCrashed')
            assert.deepEqual(lost, ['cancelled', 'closed', 'unsupported', 'crashed'])
        })

        it('PLG-05 操作失敗時分頁已不在 → GONE，不待解除之事件；仍在者交還原錯誤，已有代碼者照舊', async () => {
            await attach()
            const boom = new Error('Detached while handling command.')
            c.answers['Input.insertText'] = () => {
                throw boom
            }
            await assert.rejects(driver.insertText('a'), (e) => e === boom)
            c.answers['Target.getTargetInfo'] = () => {
                throw new Error('Debugger is not attached')
            }
            await assert.rejects(driver.insertText('a'), { code: 'GONE' })
            c.answers['Page.navigate'] = { errorText: 'net::ERR_ABORTED' }
            await assert.rejects(driver.navigate('x'), { code: 'NET' })
            c.tabs_.delete(7)
            await assert.rejects(driver.openTab(), { code: 'GONE' })
            assert.deepEqual(c.of('tabs.create'), [])
        })

        it('PLG-09 另開之分頁：於受控分頁所在之視窗、背景、about:blank', async () => {
            await attach()
            assert.equal(await driver.openTab(), 99)
            assert.deepEqual(c.of('tabs.create'), [{ windowId: 3, url: 'about:blank', active: false }])
            await driver.closeTab(99)
            assert.deepEqual(c.of('tabs.remove'), [99])
        })

    })

    describe('導頁與網址 PLG-09', () => {

        it('PLG-09 網址改變即通知：換頁、同頁內之改變；內嵌框架者不算', async () => {
            await attach()
            const urls = []
            driver.onUrl((u) => urls.push(u))
            commit(c, 'L1', 'https://example.com/1', { urlFragment: '#x' })
            c.fire('Page.navigatedWithinDocument', { frameId: 'F', url: 'https://example.com/1#y' })
            c.fire('Page.navigatedWithinDocument', { frameId: 'F', url: 'https://example.com/1#y' })
            c.fire('Page.navigatedWithinDocument', { frameId: 'CHILD', url: 'https://example.com/child' })
            commit(c, 'L2', 'https://example.com/child', { id: 'CHILD', parentId: 'F' })
            assert.deepEqual(urls, ['https://example.com/1#x', 'https://example.com/1#y'])
        })

        it('PLG-09 導頁：等到該份文件換上才完成；事件先於回覆到達、同一文件內之改變亦完成', async () => {
            await attach()
            c.answers['Page.navigate'] = { loaderId: 'L1' }
            let isDone = false
            const p = driver.navigate('https://example.com/n').then((u) => {
                isDone = true
                return u
            })
            await sleep(5)
            assert.equal(isDone, false)
            commit(c, 'L1')
            assert.equal(await p, 'https://example.com/n')
            c.answers['Page.navigate'] = () => {
                commit(c, 'L2', 'https://example.com/early')
                return { loaderId: 'L2' }
            }
            assert.equal(await driver.navigate('x'), 'https://example.com/early')
            c.answers['Page.navigate'] = () => {
                c.fire('Page.navigatedWithinDocument', { frameId: 'F', url: 'https://example.com/early#z' })
                return {}
            }
            assert.equal(await driver.navigate('x'), 'https://example.com/early#z')
        })

        it('PLG-09 導頁失敗：網路錯誤帶代碼、下載、被另一次換頁取代', async () => {
            await attach()
            c.answers['Page.navigate'] = { loaderId: 'L1', errorText: 'net::ERR_CONNECTION_REFUSED' }
            await assert.rejects(driver.navigate('x'), { code: 'NET', text: 'net::ERR_CONNECTION_REFUSED' })
            c.answers['Page.navigate'] = { loaderId: 'L1', isDownload: true }
            await assert.rejects(driver.navigate('x'), { code: 'FAILED' })
            c.answers['Page.navigate'] = { loaderId: 'L1' }
            const p = driver.navigate('x')
            await sleep(1)
            commit(c, 'OTHER')
            await assert.rejects(p, { code: 'FAILED' })
        })

    })

    describe('對話框 PLG-07', () => {

        const open = (type) => c.fire('Page.javascriptDialogOpening', { type })
        const answers = () => c.of('Page.handleJavaScriptDialog').map((p) => p.accept)

        it('PLG-07 alert、confirm、prompt 一律取消', async () => {
            await attach()
            for (const type of ['alert', 'confirm', 'prompt']) open(type)
            assert.deepEqual(answers(), [false, false, false])
        })

        it('PLG-07 指令引起之離開確認：允許時已開著之文件一律留下並以固定代碼失敗；其後之文件自動離開', async () => {
            await attach()
            c.answers['Page.navigate'] = () => {
                open('beforeunload')
                return { errorText: 'net::ERR_ABORTED' }
            }
            await assert.rejects(driver.navigate('x'), { code: 'UNSAVED' })
            assert.deepEqual(answers(), [false])
            c.answers['Runtime.evaluate'] = () => {
                open('beforeunload')
                return { result: { value: 1 } }
            }
            await assert.rejects(driver.evaluate('location.href = "x"'), { code: 'UNSAVED' }, '指令自己成功者亦告知')
            commit(c, 'L1')
            c.log.length = 0
            assert.deepEqual(await driver.evaluate('1'), { value: 1 })
            assert.deepEqual(answers(), [true])
        })

        it('PLG-07 使用者自己引起之離開確認留給使用者；開啟期間指令立即失敗，關閉後恢復', async () => {
            await attach()
            open('beforeunload')
            assert.deepEqual(answers(), [])
            const n = c.log.length
            await assert.rejects(driver.screenshot(), { code: 'DIALOG' })
            await assert.rejects(driver.mouse(MOUSE), { code: 'DIALOG' })
            assert.equal(c.log.length, n, '不下指令')
            c.fire('Page.javascriptDialogClosed', {})
            await driver.mouse(MOUSE)
            assert.equal(c.of('Input.dispatchMouseEvent').length, 1)
            open('beforeunload')
            assert.deepEqual(answers(), [], '指令已結束者，其後之離開確認仍留給使用者')
        })

    })

    describe('執行程式碼與截圖 PLG-08', () => {

        it('PLG-08 於頁面全域執行並等待 Promise；例外轉為文字；頁面已換者 GONE', async () => {
            await attach()
            c.answers['Runtime.evaluate'] = { result: { value: ['o', 'a', 1] } }
            assert.deepEqual(await driver.evaluate('"`\u2028'), { value: ['o', 'a', 1] })
            const p = c.of('Runtime.evaluate')[0]
            assert.deepEqual([p.awaitPromise, p.returnByValue, p.userGesture], [true, true, true])
            const { default: pageEval } = await import(pathToFileURL(path.join(fd, 'pageEval.js')))
            assert.equal(p.expression, `(${pageEval})(${JSON.stringify('"`\u2028')})`)
            const fail = async (exceptionDetails) => {
                c.answers['Runtime.evaluate'] = { exceptionDetails }
                return driver.evaluate('x').catch((e) => [e.code, e.text])
            }
            assert.deepEqual(await fail({ exception: { description: 'Error: boom\n    at x' } }), ['SCRIPT', 'Error: boom\n    at x'])
            assert.deepEqual(await fail({ exception: { value: 5 } }), ['SCRIPT', '5'])
            assert.deepEqual(await fail({ exception: { type: 'undefined' } }), ['SCRIPT', 'undefined'])
            assert.deepEqual(await fail({ text: 'Uncaught' }), ['SCRIPT', 'Uncaught'])
            const gone = async (message) => {
                c.answers['Runtime.evaluate'] = () => {
                    throw new Error(message)
                }
                return driver.evaluate('x').catch((e) => [e.code, e.text])
            }
            assert.deepEqual(await gone('Inspected target navigated or closed'), ['GONE', undefined])
            assert.deepEqual(await gone('{"message":"Object reference chain is too long"}'), ['SCRIPT', 'Cannot serialize result: object reference chain is too long.'])
            assert.deepEqual(await gone('Promise was collected'), ['SCRIPT', 'Resulting promise was garbage collected.'])
        })

        it('PLG-08 截圖：只截可見範圍，一併交回頁面之寬高', async () => {
            await attach()
            c.answers['Runtime.evaluate'] = { result: { value: [800, 600] } }
            c.answers['Page.captureScreenshot'] = { data: 'x' }
            assert.deepEqual(await driver.screenshot(), { data: 'x', width: 800, height: 600 })
            assert.deepEqual(c.of('Page.captureScreenshot'), [{ format: 'png' }])
        })

        it('PLG-07 截圖與滾動期間開著畫面串流，使背景分頁照常產生畫面；同時進行者共用，失敗者亦關閉', async () => {
            await attach()
            const names = () => c.log.map((e) => e[0]).filter((n) => /Screencast$|Screenshot$|Mouse/.test(n))
            c.answers['Runtime.evaluate'] = { result: { value: [800, 600] } }
            await driver.screenshot()
            assert.deepEqual(names(), ['Page.startScreencast', 'Page.captureScreenshot', 'Page.stopScreencast'])
            assert.deepEqual(c.of('Page.startScreencast'), [{ format: 'jpeg', quality: 1, maxWidth: 1, maxHeight: 1 }], '所送之圖不使用，取最小者')
            c.log.length = 0
            await driver.wheel({ x: 1, y: 2, dx: 3, dy: 4, modifiers: 0 })
            assert.deepEqual(names(), ['Page.startScreencast', 'Input.dispatchMouseEvent', 'Page.stopScreencast'])
            c.log.length = 0
            c.answers['Input.dispatchMouseEvent'] = () => sleep(20)
            await Promise.all([driver.wheel({ x: 1, y: 2, dx: 3, dy: 4, modifiers: 0 }), driver.screenshot()])
            assert.deepEqual([names().filter((n) => /Screencast/.test(n)), names().at(-1)], [['Page.startScreencast', 'Page.stopScreencast'], 'Page.stopScreencast'])
            c.log.length = 0
            c.answers['Page.captureScreenshot'] = () => {
                throw new Error('no')
            }
            await assert.rejects(driver.screenshot(), { message: 'no' })
            assert.equal(names().at(-1), 'Page.stopScreencast')
        })

        it('PLG-07 畫面串流開始後才操作、關閉後才交還；開不了者該操作失敗', async () => {
            await attach()
            const names = []
            for (const name of ['Page.startScreencast', 'Input.dispatchMouseEvent', 'Page.stopScreencast']) {
                c.answers[name] = async () => {
                    await sleep(5)
                    names.push(name)
                }
            }
            const wheel = () => driver.wheel({ x: 1, y: 2, dx: 3, dy: 4, modifiers: 0 })
            await wheel()
            assert.deepEqual(names, ['Page.startScreencast', 'Input.dispatchMouseEvent', 'Page.stopScreencast'])
            c.answers['Page.startScreencast'] = () => {
                throw new Error('no frames')
            }
            c.log.length = 0
            await assert.rejects(wheel(), { message: 'no frames' })
            assert.deepEqual(c.of('Input.dispatchMouseEvent'), [])
        })

    })

    describe('輸入 PLG-07', () => {

        it('PLG-07 按鍵：打得出文字者 keyDown、其餘 rawKeyDown；各欄照給', async () => {
            await attach()
            const KEY = { type: 'down', key: 'a', code: 'KeyA', keyCode: 65, location: 0, text: 'a', modifiers: 2, isRepeat: true, commands: ['selectAll'] }
            await driver.key(KEY)
            await driver.key({ ...KEY, text: '', location: 3 })
            await driver.key({ ...KEY, type: 'up', text: '' })
            assert.deepEqual(c.of('Input.dispatchKeyEvent'), [
                { type: 'keyDown', modifiers: 2, windowsVirtualKeyCode: 65, code: 'KeyA', key: 'a', location: 0, isKeypad: false, text: 'a', unmodifiedText: 'a', autoRepeat: true, commands: ['selectAll'] },
                { type: 'rawKeyDown', modifiers: 2, windowsVirtualKeyCode: 65, code: 'KeyA', key: 'a', location: 3, isKeypad: true, text: '', unmodifiedText: '', autoRepeat: true, commands: ['selectAll'] },
                { type: 'keyUp', modifiers: 2, windowsVirtualKeyCode: 65, code: 'KeyA', key: 'a', location: 0, isKeypad: false },
            ])
            await driver.insertText('中')
            assert.deepEqual(c.of('Input.insertText'), [{ text: '中' }])
            await driver.wheel({ x: 1, y: 2, dx: 3, dy: 4, modifiers: 1 })
            assert.deepEqual(c.of('Input.dispatchMouseEvent'), [{ type: 'mouseWheel', x: 1, y: 2, modifiers: 1, deltaX: 3, deltaY: 4 }])
        })

        it('PLG-07 滑鼠：各欄照給；按住任一鍵者帶壓力，未按與放開者為 0；送不出者該操作失敗', async () => {
            await attach()
            await driver.mouse({ type: 'move', x: 3, y: 4, button: 'none', buttons: 0, clickCount: 0, modifiers: 5 })
            await driver.mouse({ type: 'down', x: 5, y: 6, button: 'middle', buttons: 4, clickCount: 2, modifiers: 1 })
            await driver.mouse({ type: 'up', x: 7, y: 8, button: 'middle', buttons: 1, clickCount: 2, modifiers: 2 })
            assert.deepEqual(c.of('Input.dispatchMouseEvent'), [
                { type: 'mouseMoved', x: 3, y: 4, button: 'none', buttons: 0, clickCount: 0, modifiers: 5, force: 0 },
                { type: 'mousePressed', x: 5, y: 6, button: 'middle', buttons: 4, clickCount: 2, modifiers: 1, force: 0.5 },
                { type: 'mouseReleased', x: 7, y: 8, button: 'middle', buttons: 1, clickCount: 2, modifiers: 2, force: 0 },
            ])
            c.answers['Input.dispatchMouseEvent'] = () => {
                throw new Error('no')
            }
            for (const type of ['down', 'move', 'up']) await assert.rejects(driver.mouse({ ...MOUSE, type }), { message: 'no' }, type)
        })

        it('PLG-07 左鍵按住期間接手拖放，放開即交還；右鍵不接手', async () => {
            await attach()
            const intercepts = () => c.of('Input.setInterceptDrags').map((p) => p.enabled)
            await driver.mouse({ ...MOUSE, type: 'down', button: 'right', buttons: 2, clickCount: 1 })
            await driver.mouse({ ...MOUSE, type: 'up', button: 'right', buttons: 0, clickCount: 1 })
            assert.deepEqual(intercepts(), [])
            await driver.mouse({ ...MOUSE, type: 'down', clickCount: 1 })
            assert.deepEqual(intercepts(), [true])
            await driver.mouse(MOUSE)
            await driver.mouse({ ...MOUSE, type: 'up', buttons: 0, clickCount: 1 })
            assert.deepEqual(intercepts(), [true, false])
            assert.deepEqual(c.of('Input.dispatchMouseEvent').map((p) => [p.type, p.force]), [['mousePressed', 0.5], ['mouseReleased', 0], ['mousePressed', 0.5], ['mouseMoved', 0.5], ['mouseReleased', 0]])
            await driver.mouse({ ...MOUSE, type: 'down', clickCount: 1 })
            await driver.mouse({ ...MOUSE, type: 'up', button: 'right', buttons: 1, clickCount: 1 })
            assert.deepEqual(intercepts(), [true, false, true], '左鍵仍按住時放開右鍵，不交還')
        })

        it('PLG-07 按住左鍵之移動：瀏覽器告知開始拖放者隨即進入拖放，不等滿時限', async () => {
            await attach()
            await driver.mouse({ ...MOUSE, type: 'down', clickCount: 1 })
            c.answers['Input.dispatchMouseEvent'] = () => {
                c.fire('Input.dragIntercepted', { data: {} })
                return {}
            }
            const real = globalThis.setTimeout
            const waits = []
            globalThis.setTimeout = (f, ms) => waits.push(ms) // 時限不會到
            let isDone
            try {
                isDone = await Promise.race([driver.mouse(MOUSE).then(() => true), new Promise((resolve) => real(() => resolve(false), 1000))])
            }
            finally {
                globalThis.setTimeout = real
            }
            assert.deepEqual([isDone, waits.length], [true, 1])
            assert.deepEqual(c.of('Input.dispatchDragEvent').map((p) => p.type), ['dragEnter'])
        })

        it('PLG-07 瀏覽器告知開始拖放 → 改送拖放事件：進入、移過、放下；Escape 取消', async () => {
            await attach()
            const data = { items: [{ mimeType: 'text/plain' }], dragOperationsMask: 1 }
            const drags = () => c.of('Input.dispatchDragEvent').map((p) => [p.type, p.x, p.y])
            await driver.mouse({ ...MOUSE, type: 'down', clickCount: 1 })
            c.answers['Input.dispatchMouseEvent'] = () => {
                c.fire('Input.dragIntercepted', { data })
                return {}
            }
            await driver.mouse({ ...MOUSE, x: 10 })
            await driver.mouse({ ...MOUSE, x: 20 })
            c.answers['Input.dispatchMouseEvent'] = {}
            const n = c.of('Input.dispatchMouseEvent').length
            await driver.mouse({ ...MOUSE, x: 30, type: 'up', buttons: 0, clickCount: 1 })
            assert.deepEqual(drags(), [['dragEnter', 10, 2], ['dragOver', 20, 2], ['drop', 30, 2]])
            assert.deepEqual(c.of('Input.dispatchDragEvent')[2].data, data)
            assert.equal(c.of('Input.dispatchMouseEvent').length, n, '放下者不另送放開')
            await driver.mouse({ ...MOUSE, type: 'down', clickCount: 1 })
            c.fire('Input.dragIntercepted', { data })
            const ESC = { type: 'down', key: 'Escape', code: 'Escape', keyCode: 27, location: 0, text: '', modifiers: 3, isRepeat: false, commands: [] }
            await driver.key({ ...ESC, key: 'Shift', code: 'ShiftLeft', keyCode: 16 })
            assert.equal(c.of('Input.dispatchKeyEvent').length, 1, '拖放中之其他鍵照常送出')
            await driver.key(ESC)
            assert.deepEqual(c.of('Input.dispatchDragEvent').at(-1), { type: 'dragCancel', x: 0, y: 0, modifiers: 3, data: { items: [], dragOperationsMask: 65535 } })
            assert.equal(c.of('Input.dispatchKeyEvent').length, 1)
            await driver.key(ESC)
            assert.equal(c.of('Input.dispatchKeyEvent').at(-1).code, 'Escape', '不在拖放中者照常送出')
        })

        it('PLG-07 開始拖放之通知稍後才到者，仍於同一次移動進入拖放；各步送不出者該操作失敗', async () => {
            await attach()
            const no = () => {
                throw new Error('no')
            }
            c.answers['Input.setInterceptDrags'] = no
            await assert.rejects(driver.mouse({ ...MOUSE, type: 'down', clickCount: 1 }), { message: 'no' })
            await assert.rejects(driver.mouse({ ...MOUSE, type: 'up', buttons: 0, clickCount: 1 }), { message: 'no' })
            c.answers['Input.setInterceptDrags'] = {}
            await driver.mouse({ ...MOUSE, type: 'down', clickCount: 1 })
            c.answers['Input.dispatchMouseEvent'] = () => {
                setTimeout(() => c.fire('Input.dragIntercepted', { data: {} }), 5)
                return {}
            }
            await driver.mouse(MOUSE)
            assert.deepEqual(c.of('Input.dispatchDragEvent').map((p) => p.type), ['dragEnter'])
            c.answers['Input.dispatchDragEvent'] = no
            await assert.rejects(driver.mouse({ ...MOUSE, type: 'up', buttons: 0, clickCount: 1 }), { message: 'no' })
            await driver.mouse({ ...MOUSE, type: 'down', clickCount: 1 })
            await assert.rejects(driver.mouse(MOUSE), { message: 'no' })
        })

        it('PLG-07 放開之後才到之拖放通知 → 取消，頁面不停在拖放中', async () => {
            await attach()
            c.fire('Input.dragIntercepted', { data: {} })
            assert.equal(c.of('Input.cancelDragging').length, 1)
            await driver.mouse({ ...MOUSE, buttons: 0, button: 'none' })
            assert.equal(c.of('Input.dispatchDragEvent').length, 0)
        })

    })

})
