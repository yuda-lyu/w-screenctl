// 測試輔助：對容器內之虛擬顯示器（Xvfb）點擊與截圖，供點選瀏覽器自己之介面（如除錯警示列之「取消」）——除錯協定只點得到頁面內
//
// 直接以 X11 協定與 XTEST 擴充進行，不需另裝工具。只連 DISPLAY 所指之本機顯示器，且須為容器（帳本 PLG-12）。
import fs from 'node:fs'
import net from 'node:net'

// 補零至 4 之倍數
const pad = (b) => Buffer.concat([b, Buffer.alloc((4 - b.length % 4) % 4)])

// xvfb-run 所產生之授權檔，取第一筆：家族 2 位元組，其後位址、顯示器編號、方法、內容各以 2 位元組（高位在前）之長度起首
const readAuth = () => {
    const file = process.env.XAUTHORITY
    if (!file || !fs.existsSync(file)) return { name: Buffer.alloc(0), data: Buffer.alloc(0) }
    const b = fs.readFileSync(file)
    let at = 2
    const next = () => {
        const size = b.readUInt16BE(at)
        at += 2 + size
        return b.subarray(at - size, at)
    }
    next()
    next()
    return { name: next(), data: next() }
}

/**
 * 連上虛擬顯示器
 *
 * @returns {Promise<{width: Integer, height: Integer, click: Function, shot: Function, close: Function}>}
 * click(x, y) 於該處點左鍵；shot() 為 { width, height, data }，data 每像素 4 位元組（藍、綠、紅、空）
 */
export async function openDisplay() {
    if (!fs.existsSync('/.dockerenv')) throw new Error('only for the virtual display in a container')
    const n = /^:(\d+)/.exec(process.env.DISPLAY || '')?.[1]
    const socket = net.connect(`/tmp/.X11-unix/X${n}`)
    await new Promise((resolve, reject) => {
        socket.once('connect', resolve)
        socket.once('error', reject)
    })

    let buf = Buffer.alloc(0)
    let wake = () => {}
    socket.on('data', (c) => {
        buf = Buffer.concat([buf, c])
        wake()
    })
    const read = async (size) => {
        while (buf.length < size) {
            await new Promise((resolve) => {
                wake = resolve
            })
        }
        const r = buf.subarray(0, size)
        buf = buf.subarray(size)
        return r
    }
    // 回覆為 32 位元組加上其後之資料；事件與錯誤略過
    const reply = async () => {
        for (;;) {
            const head = await read(32)
            if (head[0] === 0) throw new Error(`X error ${head[1]}`)
            if (head[0] === 1) return Buffer.concat([head, await read(head.readUInt32LE(4) * 4)])
        }
    }

    const auth = readAuth()
    const hello = Buffer.alloc(12)
    hello[0] = 0x6c
    hello[2] = 11
    hello.writeUInt16LE(auth.name.length, 6)
    hello.writeUInt16LE(auth.data.length, 8)
    socket.write(Buffer.concat([hello, pad(auth.name), pad(auth.data)]))
    const head = await read(8)
    const setup = await read(head.readUInt16LE(6) * 4)
    if (head[0] !== 1) throw new Error('the display refused the connection')
    const vendor = setup.readUInt16LE(16)
    const screen = 32 + Math.ceil(vendor / 4) * 4 + setup[21] * 8
    const root = setup.readUInt32LE(screen)
    const [width, height] = [setup.readUInt16LE(screen + 20), setup.readUInt16LE(screen + 22)]

    const name = Buffer.from('XTEST\0\0\0')
    const query = Buffer.alloc(8 + name.length)
    query[0] = 98
    query.writeUInt16LE(query.length / 4, 2)
    query.writeUInt16LE(5, 4)
    name.copy(query, 8)
    socket.write(query)
    const r = await reply()
    if (r[8] !== 1) throw new Error('the display has no XTEST')
    const opcode = r[9]

    const fake = (type, detail, x = 0, y = 0) => {
        const b = Buffer.alloc(36)
        b[0] = opcode
        b[1] = 2
        b.writeUInt16LE(9, 2)
        b[4] = type
        b[5] = detail
        b.writeUInt32LE(type === 6 ? root : 0, 12)
        b.writeInt16LE(x, 24)
        b.writeInt16LE(y, 26)
        socket.write(b)
    }
    const pause = () => new Promise((resolve) => setTimeout(resolve, 60))

    return {
        width,
        height,
        click: async (x, y) => {
            fake(6, 0, x - 1, y)
            await pause()
            fake(6, 0, x, y)
            await pause()
            fake(4, 1)
            await pause()
            fake(5, 1)
            await pause()
        },
        shot: async () => {
            const b = Buffer.alloc(20)
            b[0] = 73
            b[1] = 2
            b.writeUInt16LE(5, 2)
            b.writeUInt32LE(root, 4)
            b.writeUInt16LE(width, 12)
            b.writeUInt16LE(height, 14)
            b.writeUInt32LE(0xffffffff, 16)
            socket.write(b)
            return { width, height, data: (await reply()).subarray(32, 32 + width * height * 4) }
        },
        close: () => socket.destroy(),
    }
}
