/**
 * 零依赖的 ZIP（只存不压）。
 *
 * 为什么自己写：EPUB 就是一个 zip，而 core/ 这一层不许碰 node:zlib
 * ——服务端注入与界面预览共用同一份实现，浏览器里没有 zlib。
 * 少一个依赖，导出这条链路就少一处「在壳子里跑不起来」的可能。
 *
 * 为什么可以不压缩：OCF 规范只要求 `mimetype` 必须不压缩且排第一，
 * 其余条目压不压缩是可选的。代价是文件比压缩版大一倍左右
 * ——一本一百万字的小说大约 3MB，换来的是导出零依赖、零出错的可能。
 * 需要压的时候可以在这一层后面接一个 deflate，接口不用动。
 *
 * 名字一律用 UTF-8（通用标志位 0x0800）：中文书名、中文文件名不能坏。
 */

export interface ZipInput {
  name: string;
  data: string | Uint8Array;
}

export interface ZipEntry {
  name: string;
  /** 0 = stored（不压缩）。本实现只会产出 0，读的时候如实报出来 */
  method: number;
  crc: number;
  size: number;
  offset: number;
  data: Uint8Array;
}

const enc = new TextEncoder();
const dec = new TextDecoder();

const LOCAL_SIG = 0x04034b50;
const CENTRAL_SIG = 0x02014b50;
const EOCD_SIG = 0x06054b50;
/** 通用标志位：第 11 位 = 文件名是 UTF-8 */
const FLAG_UTF8 = 0x0800;

let crcTable: Uint32Array | null = null;

function table(): Uint32Array {
  if (crcTable) return crcTable;
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  crcTable = t;
  return t;
}

/** CRC-32（IEEE 802.3），zip 用的是这一支，不是 CRC-32C */
export function crc32(buf: Uint8Array): number {
  const t = table();
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = t[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** MS-DOS 时间/日期：1980 年之前无定义，越界就钉在 1980-01-01 */
function dosDateTime(d: Date): { time: number; date: number } {
  const y = Math.max(1980, d.getFullYear());
  const time = ((d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1)) & 0xffff;
  const date = (((y - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate()) & 0xffff;
  return { time, date };
}

export interface ZipOptions {
  /** 所有条目共用的修改时间。不传就用 1980-01-01，导出结果可复现 */
  modified?: Date;
}

/**
 * 打包。条目顺序即写入顺序——EPUB 的 `mimetype` 必须排第一，
 * 所以调用方要自己把顺序排对，这里不做任何重排。
 */
export function zipSync(entries: ZipInput[], opts: ZipOptions = {}): Uint8Array {
  const { time, date } = dosDateTime(opts.modified ?? new Date(1980, 0, 1, 0, 0, 0));
  const prepared = entries.map((e) => {
    const name = enc.encode(e.name);
    const data = typeof e.data === 'string' ? enc.encode(e.data) : e.data;
    return { name, data, crc: crc32(data) };
  });

  const localSize = prepared.reduce((n, e) => n + 30 + e.name.length + e.data.length, 0);
  const centralSize = prepared.reduce((n, e) => n + 46 + e.name.length, 0);
  const out = new Uint8Array(localSize + centralSize + 22);
  const view = new DataView(out.buffer);
  const offsets: number[] = [];

  let p = 0;
  for (const e of prepared) {
    offsets.push(p);
    view.setUint32(p, LOCAL_SIG, true);
    view.setUint16(p + 4, 20, true); // 解压所需版本 2.0
    view.setUint16(p + 6, FLAG_UTF8, true);
    view.setUint16(p + 8, 0, true); // method = stored
    view.setUint16(p + 10, time, true);
    view.setUint16(p + 12, date, true);
    view.setUint32(p + 14, e.crc, true);
    view.setUint32(p + 18, e.data.length, true);
    view.setUint32(p + 22, e.data.length, true);
    view.setUint16(p + 26, e.name.length, true);
    view.setUint16(p + 28, 0, true); // 扩展字段：必须为 0（mimetype 尤其）
    p += 30;
    out.set(e.name, p);
    p += e.name.length;
    out.set(e.data, p);
    p += e.data.length;
  }

  const cdStart = p;
  for (let i = 0; i < prepared.length; i++) {
    const e = prepared[i];
    view.setUint32(p, CENTRAL_SIG, true);
    view.setUint16(p + 4, 20, true); // 生成方版本
    view.setUint16(p + 6, 20, true);
    view.setUint16(p + 8, FLAG_UTF8, true);
    view.setUint16(p + 10, 0, true);
    view.setUint16(p + 12, time, true);
    view.setUint16(p + 14, date, true);
    view.setUint32(p + 16, e.crc, true);
    view.setUint32(p + 20, e.data.length, true);
    view.setUint32(p + 24, e.data.length, true);
    view.setUint16(p + 28, e.name.length, true);
    view.setUint16(p + 30, 0, true); // extra
    view.setUint16(p + 32, 0, true); // comment
    view.setUint16(p + 34, 0, true); // 磁盘号
    view.setUint16(p + 36, 0, true); // 内部属性
    view.setUint32(p + 38, 0, true); // 外部属性
    view.setUint32(p + 42, offsets[i], true);
    p += 46;
    out.set(e.name, p);
    p += e.name.length;
  }

  view.setUint32(p, EOCD_SIG, true);
  view.setUint16(p + 4, 0, true);
  view.setUint16(p + 6, 0, true);
  view.setUint16(p + 8, prepared.length, true);
  view.setUint16(p + 10, prepared.length, true);
  view.setUint32(p + 12, centralSize, true);
  view.setUint32(p + 16, cdStart, true);
  view.setUint16(p + 20, 0, true);

  return out;
}

/**
 * 读回一个 store 型 zip。
 *
 * 用途有两个：测试里验证写出去的字节确实是个 zip；
 * 以及以后要支持「导入别人给的 epub」时，入口已经在了。
 * 遇到压缩条目不报错，只如实给出 method，交给调用方决定。
 */
export function unzipStore(buf: Uint8Array): ZipEntry[] {
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  // EOCD 在文件尾部，注释最长 65535 字节，往回扫签名
  let eocd = -1;
  const from = Math.max(0, buf.length - 22 - 0xffff);
  for (let i = buf.length - 22; i >= from; i--) {
    if (view.getUint32(i, true) === EOCD_SIG) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error('不是 zip：找不到目录结束记录');

  const count = view.getUint16(eocd + 10, true);
  let p = view.getUint32(eocd + 16, true);
  const out: ZipEntry[] = [];

  for (let i = 0; i < count; i++) {
    if (view.getUint32(p, true) !== CENTRAL_SIG) throw new Error('zip 目录项损坏');
    const method = view.getUint16(p + 10, true);
    const crc = view.getUint32(p + 16, true);
    const size = view.getUint32(p + 24, true);
    const nameLen = view.getUint16(p + 28, true);
    const extraLen = view.getUint16(p + 30, true);
    const commentLen = view.getUint16(p + 32, true);
    const offset = view.getUint32(p + 42, true);
    const name = dec.decode(buf.subarray(p + 46, p + 46 + nameLen));
    p += 46 + nameLen + extraLen + commentLen;

    if (view.getUint32(offset, true) !== LOCAL_SIG) throw new Error(`zip 条目损坏：${name}`);
    const lNameLen = view.getUint16(offset + 26, true);
    const lExtraLen = view.getUint16(offset + 28, true);
    const start = offset + 30 + lNameLen + lExtraLen;
    const data = buf.subarray(start, start + size);
    if (method === 0 && crc32(data) !== crc) throw new Error(`zip 条目校验失败：${name}`);
    out.push({ name, method, crc, size, offset, data });
  }
  return out;
}

/** 读回时把字节转成文本（测试与调试用） */
export function entryText(e: ZipEntry): string {
  return dec.decode(e.data);
}
