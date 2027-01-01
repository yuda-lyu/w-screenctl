// 測試輔助：一律拒絕啟動瀏覽器（規則帳本 PW-07）
//
// w-playwright 之 setBrowserTypeForTest 為堆疊：各案之替身全部還原後，仍在跑之流程（案失敗、逾時或提前結束而留下者）會以真的啟動器開出瀏覽器。
// 本檔於匯入時裝上 w-playwright 之 denyBrowserForTest（恆在全部替身之下），整個行程不卸除：各案之替身還原後只會回到本層而被拒絕（E_BROWSER_DENIED）。
// 凡匯入 src/WScreenctl.mjs、src/chromeManager.mjs 之測試檔皆須匯入本檔（tools/apiHarness.mjs 已匯入），由 unit-denyBrowser 掃描守住。
//
// 案內之替身以 next() 轉呼叫者不經本層（w-playwright 之 next 直接呼叫真的啟動器），故要真啟動受管之 headless shell 者須於案內明寫。
import wpw from 'w-playwright'

// denied()：本行程已拒絕之次數
export const { denied } = wpw.denyBrowserForTest()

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
