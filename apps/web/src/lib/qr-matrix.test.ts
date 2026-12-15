import { describe, expect, it } from "vitest";
import { encodeQrSvg } from "./qr-matrix";

describe("encodeQrSvg 离线二维码编码", () => {
  it("为常见社媒直达链接与小红书深链接生成合法矩阵与 SVG 路径", () => {
    const ig = encodeQrSvg("https://www.instagram.com/p/Cabc123456/");
    expect(ig).not.toBeNull();
    // 39 字节对应 Version 3（29 + 两侧各 4 格标准静区 = 37）
    expect(ig?.size).toBe(37);
    expect(ig?.pathD).toContain("M4,4h1v1h-1z");

    const xhs = encodeQrSvg("xhsdiscover://item/6a9ad416000000000d0259ed");
    expect(xhs).not.toBeNull();
    expect(xhs?.pathD.length).toBeGreaterThan(200);

    const longTikTok = encodeQrSvg(
      "https://www.tiktok.com/@techgear_daily/video/7448123456789012345?is_from_webapp=1&sender_device=pc",
    );
    expect(longTikTok).not.toBeNull();
    expect(longTikTok?.size).toBeGreaterThanOrEqual(37);
  });

  it("空串或超过容量上限的字符串安全返回 null", () => {
    expect(encodeQrSvg("   ")).toBeNull();
    expect(encodeQrSvg(`https://example.com/${"a".repeat(300)}`)).toBeNull();
  });
});
