// 型別陣列之代號，同 src/plugin/core/pageEval.js
const TYPED = {
    i8: Int8Array,
    ui8: Uint8Array,
    ui8c: Uint8ClampedArray,
    i16: Int16Array,
    ui16: Uint16Array,
    i32: Int32Array,
    ui32: Uint32Array,
    f32: Float32Array,
    f64: Float64Array,
    bi64: BigInt64Array,
    bui64: BigUint64Array,
}

// { v } 所標記之值
const SPECIALS = new Map([['null', null], ['NaN', NaN], ['Infinity', Infinity], ['-Infinity', -Infinity], ['-0', -0]])

const toBuffer = (b64) => new Uint8Array(Buffer.from(b64, 'base64')).buffer // 自有一份，不與 Buffer 之共用區塊相連

/**
 * 還原頁面傳回之值，格式見 src/plugin/core/pageEval.js；規則同 playwright-core 之 `page.evaluate`（帳本 PLG-08）
 *
 * @param {*} value 頁面傳回之值
 * @returns {*}
 */
export default function parseEvalValue(value) {
    const refs = [] // 依出現次序之物件與陣列，供 { ref } 指回

    const toArray = (items) => {
        const r = []
        refs.push(r)
        for (const v of items) r.push(parse(v))
        return r
    }

    const toObject = (items) => {
        const r = {}
        refs.push(r)
        for (let i = 0; i < items.length; i += 2) {
            const v = parse(items[i + 1])
            if (items[i] !== '__proto__') r[items[i]] = v
        }
        return r
    }

    const toError = ({ n, m, s }) => {
        const err = new Error(m)
        err.name = n
        err.stack = s
        return err
    }

    const parse = (v) => {
        if (typeof v !== 'object' || v === null) return v
        if (Array.isArray(v)) {
            const [tag, ...items] = v
            if (tag === 'a') return toArray(items)
            return tag === 'o' ? toObject(items) : undefined
        }
        if ('ref' in v) return refs[v.ref - 1]
        if ('v' in v) return SPECIALS.get(v.v)
        if ('d' in v) return new Date(v.d)
        if ('u' in v) return new URL(v.u)
        if ('bi' in v) return BigInt(v.bi)
        if ('e' in v) return toError(v.e)
        if ('r' in v) return new RegExp(v.r.p, v.r.f)
        if ('ta' in v) return new TYPED[v.ta.k](toBuffer(v.ta.b))
        if ('ab' in v) return toBuffer(v.ab.b)
        return undefined
    }

    return parse(value)
}
