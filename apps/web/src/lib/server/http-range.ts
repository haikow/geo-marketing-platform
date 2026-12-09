// HTTP 的 Range 头：视频拖动进度条时浏览器会按字节区间来要（Safari 甚至要先拿到 206 才肯播）。
// 这里只认最常见的单区间写法；其余情况（多区间、格式不对、区间倒挂）按不带 Range 处理，返回整个文件。
// 起点已经超出文件大小时返回 "unsatisfiable"，由调用方回 416。

export interface ByteRange {
  start: number;
  /** 含这一字节 */
  end: number;
}

const SINGLE_RANGE = /^bytes=(\d*)-(\d*)$/;

export function parseByteRange(header: string | null, size: number): ByteRange | "unsatisfiable" | null {
  if (header === null) return null;
  const match = SINGLE_RANGE.exec(header.trim());
  if (!match) return null;
  const from = match[1] ?? "";
  const to = match[2] ?? "";
  // "bytes=-" 没有说明要多长：当成没带 Range
  if (from === "" && to === "") return null;
  if (size <= 0) return "unsatisfiable";

  // "bytes=-500"：最后 500 个字节
  if (from === "") {
    const suffix = Number(to);
    if (!Number.isSafeInteger(suffix) || suffix <= 0) return null;
    return { start: Math.max(size - suffix, 0), end: size - 1 };
  }

  const start = Number(from);
  if (!Number.isSafeInteger(start)) return null;
  if (start >= size) return "unsatisfiable";
  // "bytes=100-"：从第 100 个字节到文件末尾
  if (to === "") return { start, end: size - 1 };
  const end = Number(to);
  if (!Number.isSafeInteger(end) || end < start) return null;
  // 终点超出文件大小时按文件末尾算
  return { start, end: Math.min(end, size - 1) };
}
