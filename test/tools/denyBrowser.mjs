// 測試輔助：瀏覽器啟動之底層替身（一律拒絕並記錄；規則帳本 PW-07）
//
// w-playwright 之 setBrowserTypeForTest 為堆疊：各案之替身全部還原後，仍在跑之流程（案失敗、逾時或提前結束而留下者）會以真的啟動器開出瀏覽器。
// 本檔於匯入時在堆疊最底層裝一個替身，整個行程不卸除：各案之替身疊在其上，還原後只會回到本層而被拒絕。
// 凡匯入 src/WScreenctl.mjs、src/chromeManager.mjs 之測試檔皆須匯入本檔（tools/apiHarness.mjs 已匯入），由 unit-denyBrowser 掃描守住。
//
// 案內之替身以 next() 轉呼叫者不經本層（w-playwright 之 next 直接呼叫真的啟動器），故要真啟動受管之 headless shell 者須於案內明寫。
import path from 'node:path'
import wpw from 'w-playwright'

// 每拒絕一次加一項：{ kind, dir }；正常之執行恆為空（unit-denyBrowser 自己之案除外）
export const denied = []

function deny(kind, dir) {
    denied.push({ kind, dir })
    process.stderr.write(`[denyBrowser] ${kind} denied: ${dir ? path.relative(process.cwd(), dir) : '(no user data dir)'}\n`)
    const err = new Error('test: real browser launch denied')
    err.code = 'E_TEST_DENY_BROWSER'
    throw err
}

wpw.setBrowserTypeForTest({
    launch: async () => deny('launch', ''),
    launchPersistentContext: async (dir) => deny('launchPersistentContext', dir),
})

/**
 * 明示放行真的瀏覽器（只供預設不執行之 momo.e2e 於明示開啟時用）
 *
 * @returns {Function} 還原函數；還原後回到拒絕
 */
export function allowRealBrowser() {
    return wpw.setBrowserTypeForTest({
        launch: (o, next) => next(),
        launchPersistentContext: (dir, o, next) => next(),
    })
}
