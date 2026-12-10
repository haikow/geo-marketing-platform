// 读图片文件头里的宽高，并核对文件内容与声明的格式是否一致。
// 只认 JPG、PNG、WebP 三种（PRD：P0 仅图片），不依赖图像库，也不解码整张图。

export interface ImageSize {
  width: number;
  height: number;
}

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const WEBM_EBML_SIGNATURE = [0x1a, 0x45, 0xdf, 0xa3];
const QUICKTIME_BOX_TYPES = new Set(["ftyp", "moov", "mdat", "wide", "free", "skip", "pnot"]);

function ascii(data: Uint8Array, start: number, end: number): string {
  return String.fromCharCode(...data.subarray(start, end));
}

/** 文件开头是不是这种图片格式的签名。 */
export function matchesImageMime(data: Uint8Array, mimeType: string): boolean {
  if (data.length < 12) return false;
  if (mimeType === "image/png") {
    return PNG_SIGNATURE.every((byte, index) => data[index] === byte);
  }
  if (mimeType === "image/jpeg") {
    return data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff;
  }
  if (mimeType === "image/webp") {
    return ascii(data, 0, 4) === "RIFF" && ascii(data, 8, 12) === "WEBP";
  }
  return false;
}

/** 已有视频文件头签名校验（MP4 / WebM / QuickTime MOV）。 */
export function matchesVideoMime(data: Uint8Array, mimeType: string): boolean {
  if (data.length < 12) return false;
  if (mimeType === "video/webm") {
    return WEBM_EBML_SIGNATURE.every((byte, index) => data[index] === byte);
  }
  if (mimeType === "video/mp4") {
    const box = ascii(data, 4, 8);
    return box === "ftyp" || box === "styp" || box === "moov";
  }
  if (mimeType === "video/quicktime") {
    return QUICKTIME_BOX_TYPES.has(ascii(data, 4, 8));
  }
  return false;
}

/** 文件头不完整或结构不对时返回 null，不抛异常。 */
function jpegSize(data: Uint8Array): ImageSize | null {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  // 依次走过各个段：先是 0xFF 和段类型，再是 2 字节的段长（含它自己）。SOF 段里是宽高。
  let offset = 2;
  while (offset + 4 <= data.length) {
    if (view.getUint8(offset) !== 0xff) return null;
    const marker = view.getUint8(offset + 1);
    // 这些是没有段长的独立标记。
    if (marker === 0xff || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) {
      offset += marker === 0xff ? 1 : 2;
      continue;
    }
    const length = view.getUint16(offset + 2);
    const isStartOfFrame =
      marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
    if (isStartOfFrame) {
      if (offset + 9 > data.length) return null;
      return { height: view.getUint16(offset + 5), width: view.getUint16(offset + 7) };
    }
    offset += 2 + length;
  }
  return null;
}

function webpSize(data: Uint8Array): ImageSize | null {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  // “WEBP”之后是子格式标记：VP8（有损）、VP8L（无损）、VP8X（扩展）。
  const chunk = ascii(data, 12, 16);
  if (chunk === "VP8 ") {
    if (data.length < 30) return null;
    return { width: view.getUint16(26, true) & 0x3fff, height: view.getUint16(28, true) & 0x3fff };
  }
  if (chunk === "VP8L") {
    if (data.length < 25) return null;
    const bits = view.getUint32(21, true);
    return { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 };
  }
  if (chunk === "VP8X") {
    if (data.length < 30) return null;
    // 画布宽高各 3 字节，小端，存的是实际值减一。
    const canvas = (at: number) =>
      view.getUint8(at) | (view.getUint8(at + 1) << 8) | (view.getUint8(at + 2) << 16);
    return { width: canvas(24) + 1, height: canvas(27) + 1 };
  }
  return null;
}

/** 从文件头读出图片的宽高。 */
export function imageSize(data: Uint8Array, mimeType: string): ImageSize | null {
  try {
    if (mimeType === "image/png") {
      // 签名 8 字节之后是 IHDR：长度、类型各 4 字节，然后是宽、高（各 4 字节，大端）。
      if (data.length < 24) return null;
      const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
      return { width: view.getUint32(16), height: view.getUint32(20) };
    }
    if (mimeType === "image/jpeg") return jpegSize(data);
    if (mimeType === "image/webp") return webpSize(data);
  } catch {
    // 数据在半路被截断时按读不出尺寸处理。
  }
  return null;
}
