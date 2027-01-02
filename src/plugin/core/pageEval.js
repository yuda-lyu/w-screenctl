/**
 * 於頁面內執行腳本，並把結果轉為可傳送之格式。本函數以原始碼文字送進頁面執行，不得引用函數以外之任何東西
 *
 * 執行語意與轉換規則同 playwright-core 之 `page.evaluate('<字串>')`：於頁面全域以間接 eval 執行，結果為函數時不呼叫，為 Promise 時等待。
 * 由伺服器之 src/util/parseEvalValue.mjs 還原；兩檔須一起改（帳本 PLG-08）
 *
 * 格式：字串、布林、一般數字照原樣；其餘為帶標記之物件或陣列——
 * `{ v }` undefined、null、NaN、±Infinity、-0；`{ bi }` BigInt；`{ d }` Date；`{ u }` URL；`{ r: { p, f } }` 正規式；`{ e: { n, m, s } }` Error；
 * `{ ta: { b, k } }` 型別陣列；`{ ab: { b } }` ArrayBuffer；`['a', …]` 陣列；`['o', 鍵, 值, …]` 物件；`{ ref }` 已出現過之物件
 *
 * @param {String} script 腳本
 * @returns {*} 可傳送之值，或其 Promise
 */
export default function pageEval(script) {
    const TYPED = {
        i8: 'Int8Array',
        ui8: 'Uint8Array',
        ui8c: 'Uint8ClampedArray',
        i16: 'Int16Array',
        ui16: 'Uint16Array',
        i32: 'Int32Array',
        ui32: 'Uint32Array',
        f32: 'Float32Array',
        f64: 'Float64Array',
        bi64: 'BigInt64Array',
        bui64: 'BigUint64Array',
    }
    const tagOf = (v) => Object.prototype.toString.call(v)
    const isA = (v, name) => typeof globalThis[name] === 'function' && v instanceof globalThis[name]
    const toBase64 = (u8) => {
        let s = ''
        for (let i = 0; i < u8.length; i += 1) s += String.fromCharCode(u8[i])
        return btoa(s)
    }

    const seen = new Map()
    let lastId = 0

    const plain = (v) => {
        if (v === undefined || typeof v === 'symbol') return { v: 'undefined' }
        if (v === null) return { v: 'null' }
        if (typeof v === 'number') {
            if (Number.isNaN(v)) return { v: 'NaN' }
            if (v === Infinity) return { v: 'Infinity' }
            if (v === -Infinity) return { v: '-Infinity' }
            return Object.is(v, -0) ? { v: '-0' } : v
        }
        if (typeof v === 'bigint') return { bi: v.toString() }
        return v // 字串、布林
    }

    const binary = (v) => {
        for (const [k, name] of Object.entries(TYPED)) {
            if (isA(v, name) || tagOf(v) === `[object ${name}]`) return { ta: { b: toBase64(new Uint8Array(v.buffer, v.byteOffset, v.byteLength)), k } }
        }
        if (isA(v, 'ArrayBuffer') || tagOf(v) === '[object ArrayBuffer]') return { ab: { b: toBase64(new Uint8Array(v)) } }
        return null
    }

    const special = (v) => {
        if (isA(v, 'Window')) return 'ref: <Window>'
        if (isA(v, 'Document')) return 'ref: <Document>'
        if (isA(v, 'Node')) return 'ref: <Node>'
        if (isA(v, 'Error') || (Object.getPrototypeOf(v) || {}).name === 'Error') {
            const head = `${v.name}: ${v.message}`
            return { e: { n: v.name, m: v.message, s: v.stack && v.stack.startsWith(head) ? v.stack : `${head}\n${v.stack}` } }
        }
        if (isA(v, 'Date') || tagOf(v) === '[object Date]') return { d: v.toJSON() }
        if (isA(v, 'URL') || tagOf(v) === '[object URL]') return { u: v.toJSON() }
        if (isA(v, 'RegExp') || tagOf(v) === '[object RegExp]') return { r: { p: v.source, f: v.flags } }
        return binary(v)
    }

    const toValue = (v) => {
        if (typeof v === 'function') return { v: 'undefined' }
        if (typeof v !== 'object' || v === null) return plain(v)
        const s = special(v)
        if (s !== null) return s
        if (seen.has(v)) return { ref: seen.get(v) }
        lastId += 1
        seen.set(v, lastId)
        if (Array.isArray(v)) {
            const a = ['a']
            for (let i = 0; i < v.length; i += 1) a.push(toValue(v[i])) // 含空位
            return a
        }
        const o = ['o']
        for (const k of Object.keys(v)) {
            let item
            try {
                item = v[k]
            }
            catch {
                continue
            }
            if (k === 'toJSON' && typeof item === 'function') {
                lastId += 1
                o.push(k, ['o'])
            }
            else {
                o.push(k, toValue(item))
            }
        }
        if (o.length > 1) return o
        // 沒有自有欄位而有 toJSON 者（如 DOMRect）取其結果
        let json
        try {
            if (typeof v.toJSON !== 'function') return o
            json = v.toJSON()
        }
        catch {
            return o
        }
        seen.delete(v)
        lastId -= 1
        return toValue(json)
    }

    const safe = (v) => {
        if (v === undefined) return undefined
        try {
            return toValue(v)
        }
        catch {
            return undefined
        }
    }

    const text = script.trim()
    const result = globalThis.eval(/^(async)?\s*function(\s|\()/.test(text) ? `(${text})` : text) // eslint-disable-line no-eval
    if (result && typeof result === 'object' && typeof result.then === 'function') return (async () => safe(await result))()
    return safe(result)
}
