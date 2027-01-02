/**
 * 把 PNG 縮放為指定之寬高，使圖之一個像素等於頁面座標之一個單位；寬高已相符（差 1 以內）者原樣交回
 *
 * 瀏覽器所截之圖以螢幕之實際像素為準，螢幕縮放或頁面縮放不是 100% 時與頁面座標不同；看圖取座標再點擊者須兩者一致
 *
 * @param {String} data PNG 之 base64
 * @param {Integer} width 頁面之 innerWidth
 * @param {Integer} height 頁面之 innerHeight
 * @returns {Promise<String>} PNG 之 base64
 */
export default async function fitImage(data, width, height) {
    // PNG 之寬高在固定位置：第 16～23 位元組，各 4 位元組
    const head = Uint8Array.from(atob(data.slice(0, 32)), (c) => c.charCodeAt(0))
    const view = new DataView(head.buffer)
    if (Math.abs(view.getUint32(16) - width) <= 1 && Math.abs(view.getUint32(20) - height) <= 1) return data

    const png = Uint8Array.from(atob(data), (c) => c.charCodeAt(0))
    const bitmap = await createImageBitmap(new Blob([png], { type: 'image/png' }))
    const canvas = new OffscreenCanvas(width, height)
    const ctx = canvas.getContext('2d')
    ctx.imageSmoothingQuality = 'high'
    ctx.drawImage(bitmap, 0, 0, width, height)
    bitmap.close()
    const u8 = new Uint8Array(await (await canvas.convertToBlob({ type: 'image/png' })).arrayBuffer())
    let s = ''
    for (let i = 0; i < u8.length; i += 32768) s += String.fromCharCode(...u8.subarray(i, i + 32768)) // 一次全部展開會超過引數個數之上限
    return btoa(s)
}
