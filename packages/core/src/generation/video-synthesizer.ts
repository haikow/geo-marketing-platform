// 9:16 竖屏推广短视频合成器（1080x1920 H.264 MP4）：
// 严格只接收已通过授权校验的品牌/本人图片素材字节与分镜脚本（绝不使用爆款库外部媒体）。
// 优先支持外部视频生成接口（VIDEO_GEN_API_URL，预留扩展），默认使用本机 FFmpeg + 高清透明排版图层直接合成可预览发布的 MP4。
import { spawn } from "node:child_process";
import { constants as fsConstants } from "node:fs";
import { access, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { deflateSync } from "node:zlib";
import { DomainError, type VideoScript } from "@geo-platform/shared";

export interface SynthesizeSourceImage {
  mimeType: string;
  data: Uint8Array;
}

export interface VideoSynthesizeRequest {
  brandName: string;
  productName: string;
  title: string;
  script: VideoScript;
  images: SynthesizeSourceImage[];
}

export type VideoSynthesizer = (request: VideoSynthesizeRequest) => Promise<{
  data: Uint8Array;
  width: number;
  height: number;
  durationSec: number;
}>;

const VIDEO_WIDTH = 1080;
const VIDEO_HEIGHT = 1920;

async function findExecutable(candidates: string[]): Promise<string | null> {
  for (const item of candidates) {
    if (!item.includes("/")) return item;
    try {
      await access(item, fsConstants.X_OK);
      return item;
    } catch {
      // 继续尝试下一个路径
    }
  }
  return null;
}

function extOfImage(mimeType: string): string {
  if (mimeType.includes("png")) return "png";
  if (mimeType.includes("webp")) return "webp";
  return "jpg";
}

// ---- 纯 Node 兜底透明 PNG 渲染器（非 macOS / Linux 容器环境也能产出带字幕卡片的 PNG 图层） ----

const GLYPHS_5X7: Record<string, number[]> = {
  A: [0x0e, 0x11, 0x11, 0x1f, 0x11, 0x11, 0x11],
  B: [0x1e, 0x11, 0x11, 0x1e, 0x11, 0x11, 0x1e],
  C: [0x0e, 0x11, 0x10, 0x10, 0x10, 0x11, 0x0e],
  D: [0x1c, 0x12, 0x11, 0x11, 0x11, 0x12, 0x1c],
  E: [0x1f, 0x10, 0x10, 0x1e, 0x10, 0x10, 0x1f],
  F: [0x1f, 0x10, 0x10, 0x1e, 0x10, 0x10, 0x10],
  G: [0x0e, 0x11, 0x10, 0x17, 0x11, 0x11, 0x0f],
  H: [0x11, 0x11, 0x11, 0x1f, 0x11, 0x11, 0x11],
  I: [0x0e, 0x04, 0x04, 0x04, 0x04, 0x04, 0x0e],
  J: [0x07, 0x02, 0x02, 0x02, 0x02, 0x12, 0x0c],
  K: [0x11, 0x12, 0x14, 0x18, 0x14, 0x12, 0x11],
  L: [0x10, 0x10, 0x10, 0x10, 0x10, 0x10, 0x1f],
  M: [0x11, 0x1b, 0x15, 0x15, 0x11, 0x11, 0x11],
  N: [0x11, 0x19, 0x15, 0x13, 0x11, 0x11, 0x11],
  O: [0x0e, 0x11, 0x11, 0x11, 0x11, 0x11, 0x0e],
  P: [0x1e, 0x11, 0x11, 0x1e, 0x10, 0x10, 0x10],
  Q: [0x0e, 0x11, 0x11, 0x11, 0x15, 0x12, 0x0d],
  R: [0x1e, 0x11, 0x11, 0x1e, 0x14, 0x12, 0x11],
  S: [0x0f, 0x10, 0x10, 0x0e, 0x01, 0x01, 0x1e],
  T: [0x1f, 0x04, 0x04, 0x04, 0x04, 0x04, 0x04],
  U: [0x11, 0x11, 0x11, 0x11, 0x11, 0x11, 0x0e],
  V: [0x11, 0x11, 0x11, 0x11, 0x11, 0x0a, 0x04],
  W: [0x11, 0x11, 0x11, 0x15, 0x15, 0x1b, 0x11],
  X: [0x11, 0x11, 0x0a, 0x04, 0x0a, 0x11, 0x11],
  Y: [0x11, 0x11, 0x0a, 0x04, 0x04, 0x04, 0x04],
  Z: [0x1f, 0x01, 0x02, 0x04, 0x08, 0x10, 0x1f],
  "0": [0x0e, 0x11, 0x13, 0x15, 0x19, 0x11, 0x0e],
  "1": [0x04, 0x0c, 0x04, 0x04, 0x04, 0x04, 0x0e],
  "2": [0x0e, 0x11, 0x01, 0x06, 0x08, 0x10, 0x1f],
  "3": [0x1f, 0x02, 0x04, 0x06, 0x01, 0x11, 0x0e],
  "4": [0x02, 0x06, 0x0a, 0x12, 0x1f, 0x02, 0x02],
  "5": [0x1f, 0x10, 0x1e, 0x01, 0x01, 0x11, 0x0e],
  "6": [0x06, 0x08, 0x10, 0x1e, 0x11, 0x11, 0x0e],
  "7": [0x1f, 0x01, 0x02, 0x04, 0x08, 0x08, 0x08],
  "8": [0x0e, 0x11, 0x11, 0x0e, 0x11, 0x11, 0x0e],
  "9": [0x0e, 0x11, 0x11, 0x0f, 0x01, 0x02, 0x0c],
  ".": [0x00, 0x00, 0x00, 0x00, 0x00, 0x0c, 0x0c],
  ",": [0x00, 0x00, 0x00, 0x00, 0x0c, 0x04, 0x08],
  "!": [0x04, 0x04, 0x04, 0x04, 0x04, 0x00, 0x04],
  "?": [0x0e, 0x11, 0x01, 0x06, 0x04, 0x00, 0x04],
  ":": [0x00, 0x0c, 0x0c, 0x00, 0x0c, 0x0c, 0x00],
  "-": [0x00, 0x00, 0x00, 0x1f, 0x00, 0x00, 0x00],
  "'": [0x04, 0x04, 0x08, 0x00, 0x00, 0x00, 0x00],
  '"': [0x0a, 0x0a, 0x00, 0x00, 0x00, 0x00, 0x00],
  "#": [0x0a, 0x1f, 0x0a, 0x0a, 0x1f, 0x0a, 0x00],
  "/": [0x01, 0x02, 0x02, 0x04, 0x08, 0x08, 0x10],
  "&": [0x0c, 0x12, 0x14, 0x08, 0x15, 0x12, 0x0d],
  " ": [0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00],
};

function crc32(buf: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    c ^= buf[i] ?? 0;
    for (let k = 0; k < 8; k += 1) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Uint8Array): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const tag = Buffer.from(type, "ascii");
  const body = Buffer.concat([tag, Buffer.from(data)]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([len, body, crc]);
}

function encodeRgbaPng(width: number, height: number, rgba: Uint8Array): Buffer {
  const stride = width * 4;
  const raw = new Uint8Array((stride + 1) * height);
  for (let y = 0; y < height; y += 1) {
    const rowStart = y * (stride + 1);
    raw[rowStart] = 0;
    raw.set(rgba.subarray(y * stride, (y + 1) * stride), rowStart + 1);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;
  const compressed = deflateSync(raw);
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", compressed),
    pngChunk("IEND", new Uint8Array(0)),
  ]);
}

function fillRoundedRect(
  rgba: Uint8Array,
  w: number,
  h: number,
  rect: { x: number; y: number; rw: number; rh: number; radius: number },
  color: [number, number, number, number],
) {
  const { x, y, rw, rh, radius } = rect;
  const [r, g, b, a] = color;
  for (let py = Math.max(0, y); py < Math.min(h, y + rh); py += 1) {
    for (let px = Math.max(0, x); px < Math.min(w, x + rw); px += 1) {
      const dx = px < x + radius ? x + radius - px : px >= x + rw - radius ? px - (x + rw - radius - 1) : 0;
      const dy = py < y + radius ? y + radius - py : py >= y + rh - radius ? py - (y + rh - radius - 1) : 0;
      if (dx * dx + dy * dy > radius * radius) continue;
      const idx = (py * w + px) * 4;
      rgba[idx] = r;
      rgba[idx + 1] = g;
      rgba[idx + 2] = b;
      rgba[idx + 3] = a;
    }
  }
}

function drawBitmapLine(
  rgba: Uint8Array,
  w: number,
  h: number,
  text: string,
  centerX: number,
  topY: number,
  scale: number,
  color: [number, number, number, number],
) {
  const upper = text.toUpperCase();
  const charStep = 6 * scale;
  const lineWidth = upper.length * charStep;
  let cursorX = Math.max(40, Math.round(centerX - lineWidth / 2));
  for (const ch of upper) {
    const rows = GLYPHS_5X7[ch] ?? GLYPHS_5X7[" "] ?? [];
    for (let gr = 0; gr < 7; gr += 1) {
      const bits = rows[gr] ?? 0;
      for (let gc = 0; gc < 5; gc += 1) {
        if (((bits >> (4 - gc)) & 1) === 0) continue;
        for (let sy = 0; sy < scale; sy += 1) {
          for (let sx = 0; sx < scale; sx += 1) {
            const px = cursorX + gc * scale + sx;
            const py = topY + gr * scale + sy;
            if (px < 0 || px >= w || py < 0 || py >= h) continue;
            const idx = (py * w + px) * 4;
            rgba[idx] = color[0];
            rgba[idx + 1] = color[1];
            rgba[idx + 2] = color[2];
            rgba[idx + 3] = color[3];
          }
        }
      }
    }
    cursorX += charStep;
  }
}

function wrapWords(text: string, maxChars: number): string[] {
  const words = text.replace(/\s+/g, " ").trim().split(" ");
  const lines: string[] = [];
  let current = "";
  for (const word of words) {
    if (!current) {
      current = word;
    } else if (current.length + 1 + word.length <= maxChars) {
      current += ` ${word}`;
    } else {
      lines.push(current);
      current = word;
    }
  }
  if (current) lines.push(current);
  return lines.slice(0, 3);
}

function renderFallbackOverlayPng(spec: OverlayCardSpec): Buffer {
  const rgba = new Uint8Array(VIDEO_WIDTH * VIDEO_HEIGHT * 4);
  // 顶部品牌与钩子胶囊
  fillRoundedRect(
    rgba,
    VIDEO_WIDTH,
    VIDEO_HEIGHT,
    { x: 84, y: 96, rw: 912, rh: 112, radius: 28 },
    [15, 28, 48, 210],
  );
  drawBitmapLine(
    rgba,
    VIDEO_WIDTH,
    VIDEO_HEIGHT,
    spec.badgeText.slice(0, 28),
    540,
    132,
    5,
    [122, 184, 255, 255],
  );

  // 下三分之一主花字与口播字幕卡片
  fillRoundedRect(
    rgba,
    VIDEO_WIDTH,
    VIDEO_HEIGHT,
    { x: 64, y: 1250, rw: 952, rh: 470, radius: 36 },
    [14, 26, 43, 224],
  );
  const mainLines = wrapWords(spec.overlayText, 20);
  mainLines.forEach((line, idx) => {
    drawBitmapLine(rgba, VIDEO_WIDTH, VIDEO_HEIGHT, line, 540, 1300 + idx * 72, 7, [255, 255, 255, 255]);
  });

  const subLines = wrapWords(spec.subtitleText || spec.ctaText, 30);
  subLines.slice(0, 2).forEach((line, idx) => {
    drawBitmapLine(rgba, VIDEO_WIDTH, VIDEO_HEIGHT, line, 540, 1535 + idx * 48, 4, [205, 222, 245, 255]);
  });

  // 底部行动引导条
  fillRoundedRect(
    rgba,
    VIDEO_WIDTH,
    VIDEO_HEIGHT,
    { x: 180, y: 1756, rw: 720, rh: 74, radius: 37 },
    [22, 119, 255, 235],
  );
  drawBitmapLine(
    rgba,
    VIDEO_WIDTH,
    VIDEO_HEIGHT,
    spec.ctaText.slice(0, 26),
    540,
    1778,
    4,
    [255, 255, 255, 255],
  );

  return encodeRgbaPng(VIDEO_WIDTH, VIDEO_HEIGHT, rgba);
}

interface OverlayCardSpec {
  outPath: string;
  badgeText: string;
  overlayText: string;
  subtitleText: string;
  ctaText: string;
  sceneIndex: number;
  totalScenes: number;
}

/** 在 macOS 上通过 JXA AppKit CoreText 一次批量渲染高清抗锯齿排版 PNG 图层；非 macOS 自动回退纯 Node 渲染。 */
async function renderOverlayCards(specs: OverlayCardSpec[]): Promise<void> {
  const osascriptBin = await findExecutable(["/usr/bin/osascript"]);
  if (osascriptBin && process.platform === "darwin") {
    const jxaScript = `
ObjC.import("AppKit");
ObjC.import("Foundation");

const specs = JSON.parse($.NSProcessInfo.processInfo.environment.objectForKey("GEO_OVERLAY_SPECS").js);

function color(r, g, b, a) {
  return $.NSColor.colorWithCalibratedRedGreenBlueAlpha(r / 255, g / 255, b / 255, a);
}

function drawCenteredText(text, rect, fontSize, weight, textColor) {
  if (!text) return;
  const style = $.NSMutableParagraphStyle.alloc.init;
  style.setAlignment($.NSTextAlignmentCenter);
  style.setLineBreakMode($.NSLineBreakByWordWrapping);
  const font = $.NSFont.systemFontOfSizeWeight(fontSize, weight);
  const attrs = $.NSDictionary.dictionaryWithObjectsForKeys(
    [font, textColor, style],
    [$.NSFontAttributeName, $.NSForegroundColorAttributeName, $.NSParagraphStyleAttributeName]
  );
  const nsText = $.NSString.stringWithString(String(text));
  const bounds = nsText.boundingRectWithSizeOptionsAttributes(
    $.NSMakeSize(rect.width, rect.height),
    $.NSStringDrawingUsesLineFragmentOrigin,
    attrs
  );
  const drawY = rect.y + Math.max(0, (rect.height - bounds.size.height) / 2);
  nsText.drawInRectWithAttributes($.NSMakeRect(rect.x, drawY, rect.width, rect.height), attrs);
}

for (const item of specs) {
  const rep = $.NSBitmapImageRep.alloc.initWithBitmapDataPlanesPixelsWidePixelsHighBitsPerSampleSamplesPerPixelHasAlphaIsPlanarColorSpaceNameBytesPerRowBitsPerPixel(
    null, ${VIDEO_WIDTH}, ${VIDEO_HEIGHT}, 8, 4, true, false, $.NSCalibratedRGBColorSpace, 0, 0
  );
  const ctx = $.NSGraphicsContext.graphicsContextWithBitmapImageRep(rep);
  $.NSGraphicsContext.saveGraphicsState;
  $.NSGraphicsContext.setCurrentContext(ctx);

  // 顶部品牌与钩子标签栏（AppKit 原点在左下角）
  color(14, 26, 43, 0.82).setFill;
  $.NSBezierPath.bezierPathWithRoundedRectXRadiusYRadius($.NSMakeRect(76, 1716, 928, 108), 32, 32).fill;
  drawCenteredText(item.badgeText, { x: 108, y: 1724, width: 864, height: 92 }, 32, 0.6, color(148, 198, 255, 1));

  // 下部毛玻璃深色文案主卡
  color(12, 23, 39, 0.86).setFill;
  $.NSBezierPath.bezierPathWithRoundedRectXRadiusYRadius($.NSMakeRect(60, 236, 960, 440), 40, 40).fill;
  color(66, 133, 244, 0.45).setStroke;
  const border = $.NSBezierPath.bezierPathWithRoundedRectXRadiusYRadius($.NSMakeRect(60, 236, 960, 440), 40, 40);
  border.setLineWidth(2.5);
  border.stroke;

  drawCenteredText(item.overlayText, { x: 104, y: 420, width: 872, height: 220 }, 54, 0.75, color(255, 255, 255, 1));
  drawCenteredText(item.subtitleText, { x: 112, y: 268, width: 856, height: 136 }, 31, 0.25, color(206, 223, 245, 0.96));

  // 分镜进度指示条
  const dotW = 56;
  const gap = 14;
  const totalW = item.totalScenes * dotW + (item.totalScenes - 1) * gap;
  let startX = (${VIDEO_WIDTH} - totalW) / 2;
  for (let i = 1; i <= item.totalScenes; i++) {
    if (i === item.sceneIndex) color(22, 119, 255, 1).setFill;
    else color(255, 255, 255, 0.28).setFill;
    $.NSBezierPath.bezierPathWithRoundedRectXRadiusYRadius($.NSMakeRect(startX, 696, dotW, 10), 5, 5).fill;
    startX += dotW + gap;
  }

  // 底部蓝色 CTA 胶囊
  color(22, 119, 255, 0.94).setFill;
  $.NSBezierPath.bezierPathWithRoundedRectXRadiusYRadius($.NSMakeRect(160, 112, 760, 88), 44, 44).fill;
  drawCenteredText(item.ctaText, { x: 190, y: 118, width: 700, height: 76 }, 30, 0.65, color(255, 255, 255, 1));

  $.NSGraphicsContext.restoreGraphicsState;
  const pngData = rep.representationUsingTypeProperties($.NSBitmapImageFileTypePNG, $.NSDictionary.dictionary);
  pngData.writeToFileAtomically($(item.outPath), true);
}
`;
    const ok = await new Promise<boolean>((resolve) => {
      const proc = spawn(/* turbopackIgnore: true */ osascriptBin, ["-l", "JavaScript", "-e", jxaScript], {
        env: { ...process.env, GEO_OVERLAY_SPECS: JSON.stringify(specs) },
        stdio: "ignore",
      });
      const timer = setTimeout(() => proc.kill("SIGKILL"), 12_000);
      proc.on("error", () => {
        clearTimeout(timer);
        resolve(false);
      });
      proc.on("close", (code) => {
        clearTimeout(timer);
        resolve(code === 0);
      });
    });
    if (ok) return;
  }

  for (const spec of specs) {
    await writeFile(spec.outPath, renderFallbackOverlayPng(spec));
  }
}

async function runFfmpeg(ffmpegBin: string, args: string[], timeoutMs = 90_000): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const proc = spawn(/* turbopackIgnore: true */ ffmpegBin, args, { stdio: ["ignore", "ignore", "pipe"] });
    let stderr = "";
    const timer = setTimeout(() => {
      proc.kill("SIGKILL");
      reject(new DomainError("INTERNAL", "短视频合成超时，请缩短分镜时长后重试"));
    }, timeoutMs);
    proc.stderr.setEncoding("utf8");
    proc.stderr.on("data", (chunk: string) => {
      stderr += chunk;
    });
    proc.on("error", (err) => {
      clearTimeout(timer);
      reject(new DomainError("INTERNAL", `FFmpeg 启动失败：${err.message}`));
    });
    proc.on("close", (code) => {
      clearTimeout(timer);
      if (code === 0) resolve();
      else reject(new DomainError("INTERNAL", `短视频合成失败：${stderr.slice(-260) || `exit=${code}`}`));
    });
  });
}

/**
 * 默认视频合成器：
 * 1. 若配置了外部视频模型网关 VIDEO_GEN_API_URL，优先通过标准 JSON 协议调用外部成片接口；
 * 2. 默认使用本机 FFmpeg 将授权产品图合成带微动景深背景、高清卡片排版花字与静音音轨的 9:16 H.264 MP4。
 */
export const defaultVideoSynthesizer: VideoSynthesizer = async (request) => {
  if (request.images.length === 0) {
    throw new DomainError("VALIDATION", "合成短视频至少需要 1 张已获授权的产品图片");
  }

  const externalEndpoint = process.env.VIDEO_GEN_API_URL?.trim();
  if (externalEndpoint) {
    const headers: Record<string, string> = { "content-type": "application/json" };
    if (process.env.VIDEO_GEN_API_KEY?.trim()) {
      headers.authorization = `Bearer ${process.env.VIDEO_GEN_API_KEY.trim()}`;
    }
    const resp = await fetch(externalEndpoint, {
      method: "POST",
      headers,
      body: JSON.stringify({
        aspectRatio: "9:16",
        width: VIDEO_WIDTH,
        height: VIDEO_HEIGHT,
        brandName: request.brandName,
        productName: request.productName,
        title: request.title,
        script: request.script,
        imagesBase64: request.images.map((img) => ({
          mimeType: img.mimeType,
          dataBase64: Buffer.from(img.data).toString("base64"),
        })),
      }),
      signal: AbortSignal.timeout(180_000),
    });
    if (!resp.ok) {
      throw new DomainError("INTERNAL", `外部视频生成服务返回 HTTP ${resp.status}`);
    }
    const bytes = new Uint8Array(await resp.arrayBuffer());
    const durationSec = request.script.scenes.reduce((sum, s) => sum + s.durationSec, 0);
    return { data: bytes, width: VIDEO_WIDTH, height: VIDEO_HEIGHT, durationSec };
  }

  const ffmpegBin = await findExecutable(["/opt/homebrew/bin/ffmpeg", "/usr/local/bin/ffmpeg", "ffmpeg"]);
  if (!ffmpegBin) {
    throw new DomainError("INTERNAL", "服务器未检测到 FFmpeg，暂时无法在本地合成 MP4 短视频");
  }

  const workDir = await mkdtemp(path.join(os.tmpdir(), "geo-video-synth-"));
  try {
    const imagePaths: string[] = [];
    for (let i = 0; i < request.images.length; i += 1) {
      const img = request.images[i];
      if (!img) continue;
      const imgPath = path.join(workDir, `source-${i + 1}.${extOfImage(img.mimeType)}`);
      await writeFile(imgPath, img.data);
      imagePaths.push(imgPath);
    }

    const scenes = request.script.scenes;
    const badgePrefix = `${request.brandName} · ${request.productName}`.slice(0, 36);
    const ctaText = (request.script.ctaLine || "Tap link to get the official app").slice(0, 64);

    const overlaySpecs: OverlayCardSpec[] = scenes.map((scene, idx) => ({
      outPath: path.join(workDir, `overlay-${idx + 1}.png`),
      badgeText: idx === 0 ? request.script.hookLine.slice(0, 56) : badgePrefix,
      overlayText: scene.overlayText,
      subtitleText: scene.voiceover || request.title,
      ctaText,
      sceneIndex: idx + 1,
      totalScenes: scenes.length,
    }));
    await renderOverlayCards(overlaySpecs);

    const segmentPaths: string[] = [];
    let totalDurationSec = 0;
    for (let idx = 0; idx < scenes.length; idx += 1) {
      const scene = scenes[idx];
      const spec = overlaySpecs[idx];
      const sourcePath = imagePaths[idx % imagePaths.length];
      if (!scene || !spec || !sourcePath) continue;

      const dur = Math.min(Math.max(scene.durationSec, 2), 12);
      totalDurationSec += dur;
      const segPath = path.join(workDir, `seg-${idx + 1}.mp4`);
      // 9:16 视觉构图：底层铺满高斯柔焦暗化背景，中上部居中呈现高清原比例授权产品图，再叠加透明抗锯齿花字卡片图层
      const filter = [
        "[0:v]scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920,boxblur=24:4,eq=brightness=-0.22:saturation=1.08[bg]",
        "[0:v]scale=900:900:force_original_aspect_ratio=decrease[fg]",
        "[bg][fg]overlay=(W-w)/2:280[stage]",
        "[stage][1:v]overlay=0:0,format=yuv420p[v]",
      ].join(";");

      await runFfmpeg(ffmpegBin, [
        "-hide_banner",
        "-loglevel",
        "error",
        "-y",
        "-loop",
        "1",
        "-t",
        String(dur),
        "-i",
        sourcePath,
        "-loop",
        "1",
        "-t",
        String(dur),
        "-i",
        spec.outPath,
        "-filter_complex",
        filter,
        "-map",
        "[v]",
        "-r",
        "24",
        "-c:v",
        "libx264",
        "-preset",
        "veryfast",
        "-crf",
        "22",
        segPath,
      ]);
      segmentPaths.push(segPath);
    }

    const concatListPath = path.join(workDir, "concat.txt");
    await writeFile(concatListPath, segmentPaths.map((p) => `file '${p.replace(/'/g, "'\\''")}'`).join("\n"));
    const finalPath = path.join(workDir, "final.mp4");

    await runFfmpeg(ffmpegBin, [
      "-hide_banner",
      "-loglevel",
      "error",
      "-y",
      "-f",
      "concat",
      "-safe",
      "0",
      "-i",
      concatListPath,
      "-f",
      "lavfi",
      "-i",
      "anullsrc=channel_layout=stereo:sample_rate=44100",
      "-c:v",
      "copy",
      "-c:a",
      "aac",
      "-b:a",
      "96k",
      "-shortest",
      "-movflags",
      "+faststart",
      finalPath,
    ]);

    const bytes = new Uint8Array(await readFile(finalPath));
    return {
      data: bytes,
      width: VIDEO_WIDTH,
      height: VIDEO_HEIGHT,
      durationSec: totalDurationSec,
    };
  } finally {
    await rm(workDir, { recursive: true, force: true }).catch(() => {});
  }
};
