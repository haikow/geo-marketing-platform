// Range 头的解析：视频能不能拖进度条、Safari 能不能播，都取决于这里认不认得浏览器的写法。
import { describe, expect, it } from "vitest";
import { parseByteRange } from "./http-range.ts";

describe("HTTP Range 头", () => {
  const SIZE = 1000;

  it("不带 Range 是整个文件", () => {
    expect(parseByteRange(null, SIZE)).toBeNull();
    expect(parseByteRange("", SIZE)).toBeNull();
  });

  it("认得出三种单区间的写法", () => {
    expect(parseByteRange("bytes=0-", SIZE)).toEqual({ start: 0, end: 999 });
    // 浏览器探测视频时长时只要开头一小段
    expect(parseByteRange("bytes=0-1", SIZE)).toEqual({ start: 0, end: 1 });
    expect(parseByteRange("bytes=500-749", SIZE)).toEqual({ start: 500, end: 749 });
    expect(parseByteRange(" bytes=200-299 ", SIZE)).toEqual({ start: 200, end: 299 });
    // 最后 100 个字节
    expect(parseByteRange("bytes=-100", SIZE)).toEqual({ start: 900, end: 999 });
    // 要的比文件还长：按文件末尾算
    expect(parseByteRange("bytes=-5000", SIZE)).toEqual({ start: 0, end: 999 });
    expect(parseByteRange("bytes=900-99999", SIZE)).toEqual({ start: 900, end: 999 });
  });

  it("起点超出文件是“满足不了”，由路由回 416；空文件也一样", () => {
    expect(parseByteRange("bytes=1000-", SIZE)).toBe("unsatisfiable");
    expect(parseByteRange("bytes=5000-6000", SIZE)).toBe("unsatisfiable");
    expect(parseByteRange("bytes=0-", 0)).toBe("unsatisfiable");
  });

  it("看不懂的写法不当成区间：按整个文件返回，不至于让视频打不开", () => {
    // 多区间（浏览器取视频时不会用）、倒挂、空写法、不是 bytes 单位
    expect(parseByteRange("bytes=0-99,200-299", SIZE)).toBeNull();
    expect(parseByteRange("bytes=900-100", SIZE)).toBeNull();
    expect(parseByteRange("bytes=-", SIZE)).toBeNull();
    expect(parseByteRange("bytes=-0", SIZE)).toBeNull();
    expect(parseByteRange("items=0-99", SIZE)).toBeNull();
    expect(parseByteRange("bytes=abc-", SIZE)).toBeNull();
  });
});
