// 測試輔助：於 Linux 容器內載入本套件時，以空殼取代 Windows 之系統級後端——它會連帶載入只有 Windows 版執行檔之套件。
// 匯入本檔之後才以 import() 載入 src/WScreenctl.mjs。只供須在容器執行之測試使用，不影響受測之外掛驅動。
import { registerHooks } from 'node:module'

if (process.platform !== 'win32') {
    registerHooks({
        resolve(specifier, context, next) {
            if (specifier === './backend/bkWin.mjs') return { url: 'data:text/javascript,export default {}', shortCircuit: true }
            return next(specifier, context)
        },
    })
}
