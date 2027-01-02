import rollupFiles from 'w-package-tools/src/rollupFiles.mjs'
import getFiles from 'w-package-tools/src/getFiles.mjs'


let fdSrc = './src'
let fdTar = './dist'


rollupFiles({
    fns: getFiles(fdSrc).filter((fn) => fn !== 'exportPlugin.mjs'), // 須讀同夾之 plugin/ 原始檔，只由原始碼路徑匯入
    fdSrc,
    fdTar,
    nameDistType: 'kebabCase',
    globals: {
        'path': 'path',
        'fs': 'fs',
        'os': 'os',
        'util': 'util',
        'crypto': 'crypto',
        'child_process': 'child_process',
        'http': 'http',
        '@hapi/hapi': '@hapi/hapi',
        'joi': 'joi',
        'ws': 'ws',
        'w-playwright': 'w-playwright',
        'sharp': 'sharp',
        'screenshot-desktop': 'screenshot-desktop',
        '@techstark/opencv-js': '@techstark/opencv-js',
    },
    external: [
        'path',
        'fs',
        'os',
        'util',
        'crypto',
        'child_process',
        'http',
        '@hapi/hapi',
        'joi',
        'ws',
        'w-playwright',
        'sharp',
        'screenshot-desktop',
        '@techstark/opencv-js',
    ],
})
