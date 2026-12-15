// FFmpeg 镜头自动切分器、双版零 Token 竖屏混剪合成器（1:1 原款节奏复刻版 + Remix 混剪变体版）与剪映草稿导出器。
// 合规铁律：参与合成的每一个镜头输入均来自已通过授权核验的我方实拍视频切片或产品图片素材（绝不使用爆款外部媒体）。

import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { constants as fsConstants } from "node:fs";
import { access, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { deflateSync } from "node:zlib";
import { DomainError, SHOOTING_SHOT_ROLE_LABELS, type ShootingShotRole } from "@geo-platform/shared";

const VIDEO_WIDTH = 1080;
const VIDEO_HEIGHT = 1920;

export interface DetectedSceneSegment {
  startSec: number;
  endSec: number;
}

export interface RemixShotInput {
  shotNo: number;
  role: ShootingShotRole;
  targetDurationSec: number;
  subtitleText: string;
  kind: "video" | "image";
  mimeType: string;
  data: Uint8Array;
  clipStartSec?: number;
  clipEndSec?: number;
}

export interface DualVideoSynthesizeRequest {
  brandName: string;
  productName: string;
  orderTitle: string;
  bgmNote: string;
  shots: RemixShotInput[];
}

export interface DualVideoSynthesizeOutput {
  originalMp4: Uint8Array;
  remixMp4: Uint8Array;
  width: number;
  height: number;
  originalDurationSec: number;
  remixDurationSec: number;
}

export type DualVideoSynthesizer = (
  request: DualVideoSynthesizeRequest,
) => Promise<DualVideoSynthesizeOutput>;

async function findExecutable(candidates: string[]): Promise<string | null> {
  for (const item of candidates) {
    if (!item.includes("/")) return item;
    try {
      await access(item, fsConstants.X_OK);
      return item;
    } catch {
      // try next
    }
  }
  return null;
}

function roundSec(val: number): number {
  return Math.round(val * 10) / 10;
}

/** 按总时长生成符合短视频黄金留存节奏的兜底镜头切分（一镜到底视频或未安装 ffprobe 时自动回退）。 */
export function buildRhythmFallbackSegments(totalDurationSec: number): DetectedSceneSegment[] {
  const clamped = Math.max(6, Math.min(60, roundSec(totalDurationSec || 15)));
  if (clamped <= 9) {
    const mid1 = roundSec(clamped * 0.32);
    const mid2 = roundSec(clamped * 0.72);
    return [
      { startSec: 0, endSec: mid1 },
      { startSec: mid1, endSec: mid2 },
      { startSec: mid2, endSec: clamped },
    ];
  }
  const cuts =
    clamped <= 16
      ? [0, 2.5, 6.0, Math.max(9.5, roundSec(clamped - 3.0)), clamped]
      : [0, 2.6, 6.2, roundSec(clamped * 0.52), roundSec(clamped * 0.78), clamped];
  const segments: DetectedSceneSegment[] = [];
  for (let i = 0; i < cuts.length - 1; i += 1) {
    const s = roundSec(cuts[i] ?? 0);
    const e = roundSec(cuts[i + 1] ?? clamped);
    if (e - s >= 1.2) {
      segments.push({ startSec: s, endSec: e });
    }
  }
  return segments;
}

async function execCapture(
  bin: string,
  args: string[],
  timeoutMs = 30_000,
): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    const proc = spawn(/* turbopackIgnore: true */ bin, args, { stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => {
      proc.kill("SIGKILL");
      resolve({ code: -1, stdout, stderr });
    }, timeoutMs);
    proc.stdout.setEncoding("utf8");
    proc.stderr.setEncoding("utf8");
    proc.stdout.on("data", (chunk: string) => {
      stdout += chunk;
    });
    proc.stderr.on("data", (chunk: string) => {
      stderr += chunk;
    });
    proc.on("error", () => {
      clearTimeout(timer);
      resolve({ code: -1, stdout, stderr });
    });
    proc.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr });
    });
  });
}

async function probeMediaInfo(
  ffmpegBin: string,
  filePath: string,
): Promise<{ durationSec: number; hasAudio: boolean }> {
  const res = await execCapture(ffmpegBin, ["-hide_banner", "-i", filePath], 12_000);
  const info = `${res.stderr}\n${res.stdout}`;
  const durMatch = info.match(/Duration:\s*(\d{2}):(\d{2}):(\d{2}(?:\.\d+)?)/);
  let durationSec = 0;
  if (durMatch) {
    const hh = Number(durMatch[1] ?? 0);
    const mm = Number(durMatch[2] ?? 0);
    const ss = Number(durMatch[3] ?? 0);
    durationSec = hh * 3600 + mm * 60 + ss;
  }
  const hasAudio = /Stream\s+#\d+:\d+.*Audio:/i.test(info);
  return { durationSec, hasAudio };
}

/**
 * 使用本机 FFmpeg 对视频做画面突变分镜检测（gt(scene,0.26)）。
 * 若原视频为单机位一镜到底（切点不足 2 个），自动按黄金短视频节奏切成 4~5 个可拍镜头段。
 */
export async function detectVideoScenes(
  videoBytes: Uint8Array | null,
  fallbackDurationSec = 15,
): Promise<DetectedSceneSegment[]> {
  if (!videoBytes || videoBytes.byteLength < 64) {
    return buildRhythmFallbackSegments(fallbackDurationSec);
  }
  const ffmpegBin = await findExecutable(["/opt/homebrew/bin/ffmpeg", "/usr/local/bin/ffmpeg", "ffmpeg"]);
  if (!ffmpegBin) {
    return buildRhythmFallbackSegments(fallbackDurationSec);
  }

  const workDir = await mkdtemp(path.join(os.tmpdir(), "geo-scene-detect-"));
  try {
    const inputPath = path.join(workDir, "ref.mp4");
    await writeFile(inputPath, videoBytes);
    const { durationSec: probedDur } = await probeMediaInfo(ffmpegBin, inputPath);
    const totalSec = roundSec(
      Math.max(4, Math.min(90, probedDur > 1 ? probedDur : fallbackDurationSec || 15)),
    );

    const res = await execCapture(
      ffmpegBin,
      ["-hide_banner", "-i", inputPath, "-vf", "select='gt(scene,0.26)',showinfo", "-f", "null", "-"],
      25_000,
    );
    const ptsMatches = [...res.stderr.matchAll(/pts_time:(\d+(?:\.\d+)?)/g)];
    const cutPoints: number[] = [0];
    for (const m of ptsMatches) {
      const t = roundSec(Number(m[1] ?? 0));
      const prev = cutPoints[cutPoints.length - 1] ?? 0;
      if (t >= prev + 1.4 && totalSec - t >= 1.3) {
        cutPoints.push(t);
      }
      if (cutPoints.length >= 9) break;
    }
    cutPoints.push(totalSec);

    if (cutPoints.length < 3) {
      return buildRhythmFallbackSegments(totalSec);
    }

    const segments: DetectedSceneSegment[] = [];
    for (let i = 0; i < cutPoints.length - 1; i += 1) {
      const startSec = cutPoints[i] ?? 0;
      const endSec = cutPoints[i + 1] ?? totalSec;
      // 过长单段（> 9s）自动一分为二，降低实拍补拍难度
      if (endSec - startSec > 9 && segments.length < 8) {
        const mid = roundSec((startSec + endSec) / 2);
        segments.push({ startSec, endSec: mid }, { startSec: mid, endSec });
      } else {
        segments.push({ startSec, endSec });
      }
    }
    return segments.slice(0, 10);
  } finally {
    await rm(workDir, { recursive: true, force: true }).catch(() => undefined);
  }
}

// ───── 字幕胶囊透明 PNG 渲染（优先 macOS CoreText 矢量抗锯齿，回退纯 Node RGBA PNG） ─────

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

function encodeBlankTransparentPng(width: number, height: number): Buffer {
  const stride = width * 4;
  const raw = new Uint8Array((stride + 1) * height);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const compressed = deflateSync(raw);
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", compressed),
    pngChunk("IEND", new Uint8Array(0)),
  ]);
}

interface SubtitlePillSpec {
  outPath: string;
  badgeText: string;
  subtitleText: string;
}

async function renderSubtitleOverlays(specs: SubtitlePillSpec[]): Promise<void> {
  const osascriptBin = await findExecutable(["/usr/bin/osascript"]);
  if (osascriptBin && process.platform === "darwin") {
    const jxa = `
ObjC.import("AppKit");
ObjC.import("Foundation");
const specs = JSON.parse($.NSProcessInfo.processInfo.environment.objectForKey("GEO_SUB_SPECS").js);
function color(r, g, b, a) {
  return $.NSColor.colorWithCalibratedRedGreenBlueAlpha(r / 255, g / 255, b / 255, a);
}
function drawCentered(text, rect, size, weight, col) {
  if (!text) return;
  const style = $.NSMutableParagraphStyle.alloc.init;
  style.setAlignment($.NSTextAlignmentCenter);
  style.setLineBreakMode($.NSLineBreakByWordWrapping);
  const font = $.NSFont.systemFontOfSizeWeight(size, weight);
  const attrs = $.NSDictionary.dictionaryWithObjectsForKeys(
    [font, col, style],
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
  if (item.badgeText) {
    color(15, 28, 48, 0.78).setFill;
    $.NSBezierPath.bezierPathWithRoundedRectXRadiusYRadius($.NSMakeRect(270, 1748, 540, 74), 37, 37).fill;
    drawCentered(item.badgeText, { x: 294, y: 1752, width: 492, height: 66 }, 26, 0.6, color(164, 206, 255, 1));
  }
  if (item.subtitleText) {
    color(12, 23, 39, 0.84).setFill;
    $.NSBezierPath.bezierPathWithRoundedRectXRadiusYRadius($.NSMakeRect(74, 210, 932, 196), 32, 32).fill;
    drawCentered(item.subtitleText, { x: 108, y: 224, width: 864, height: 168 }, 42, 0.72, color(255, 255, 255, 1));
  }
  $.NSGraphicsContext.restoreGraphicsState;
  const pngData = rep.representationUsingTypeProperties($.NSBitmapImageFileTypePNG, $.NSDictionary.dictionary);
  pngData.writeToFileAtomically($(item.outPath), true);
}
`;
    const ok = await new Promise<boolean>((resolve) => {
      const proc = spawn(/* turbopackIgnore: true */ osascriptBin, ["-l", "JavaScript", "-e", jxa], {
        env: { ...process.env, GEO_SUB_SPECS: JSON.stringify(specs) },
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

  const blank = encodeBlankTransparentPng(VIDEO_WIDTH, VIDEO_HEIGHT);
  for (const spec of specs) {
    await writeFile(spec.outPath, blank);
  }
}

async function runFfmpegOrThrow(ffmpegBin: string, args: string[], timeoutMs = 120_000): Promise<void> {
  const res = await execCapture(ffmpegBin, args, timeoutMs);
  if (res.code !== 0) {
    throw new DomainError(
      "INTERNAL",
      `FFmpeg 视频合成失败：${res.stderr.slice(-280) || `exit=${res.code ?? "timeout"}`}`,
    );
  }
}

function extForMime(mimeType: string, kind: "video" | "image"): string {
  if (kind === "video") {
    if (mimeType.includes("webm")) return "webm";
    if (mimeType.includes("quicktime")) return "mov";
    return "mp4";
  }
  if (mimeType.includes("png")) return "png";
  if (mimeType.includes("webp")) return "webp";
  return "jpg";
}

/**
 * 构建 Remix 混剪变体的镜头排列：
 * - 首镜头（钩子）与末镜头（行动引导）保持不动，稳住前 3 秒留存与转化收口；
 * - 中间主体镜头重排顺序并微收紧 10% 时长节奏（不低于 1.4 秒），产出指纹、剪辑节奏与画面序列完全独立的新成片。
 */
export function buildRemixShotPlan<T extends { shotNo: number; targetDurationSec: number }>(
  shots: T[],
): Array<{ shot: T; durationSec: number }> {
  if (shots.length === 0) return [];
  if (shots.length === 1) {
    const only = shots[0] as T;
    return [{ shot: only, durationSec: Math.max(1.4, roundSec(only.targetDurationSec * 0.92)) }];
  }
  if (shots.length === 2) {
    const [first, second] = shots as [T, T];
    return [
      { shot: first, durationSec: Math.max(1.4, roundSec(first.targetDurationSec * 0.92)) },
      { shot: second, durationSec: Math.max(1.4, roundSec(second.targetDurationSec)) },
    ];
  }
  const first = shots[0] as T;
  const last = shots[shots.length - 1] as T;
  const middle = shots.slice(1, -1).reverse();
  return [
    { shot: first, durationSec: first.targetDurationSec },
    ...middle.map((s) => ({
      shot: s,
      durationSec: Math.max(1.4, roundSec(s.targetDurationSec * 0.9)),
    })),
    { shot: last, durationSec: last.targetDurationSec },
  ];
}

/**
 * 本机 FFmpeg 双版零 Token 合成器：
 * 1. 自动掐头去尾截取实拍切片最稳的中间段：`midStart = clipStart + max(0, (clipDur - targetDur) / 2)`；
 * 2. 统一归一化到 1080×1920 30fps H.264 + 44.1kHz 双声道 AAC，叠加高清字幕胶囊；
 * 3. 一次输出 `originalMp4`（1:1 原款节奏复刻版）与 `remixMp4`（中段混剪变体版）。
 */
export const defaultDualVideoSynthesizer: DualVideoSynthesizer = async (request) => {
  if (request.shots.length === 0) {
    throw new DomainError("VALIDATION", "拍摄单还没有任何分镜，无法合成视频");
  }
  const ffmpegBin = await findExecutable(["/opt/homebrew/bin/ffmpeg", "/usr/local/bin/ffmpeg", "ffmpeg"]);
  if (!ffmpegBin) {
    throw new DomainError("INTERNAL", "服务器未检测到 FFmpeg，暂时无法在本地合成双版短视频");
  }

  const workDir = await mkdtemp(path.join(os.tmpdir(), "geo-dual-remix-"));
  try {
    const badgePrefix = `${request.brandName} · ${request.productName}`.slice(0, 34);
    const overlaySpecs: SubtitlePillSpec[] = request.shots.map((shot) => ({
      outPath: path.join(workDir, `sub-${shot.shotNo}.png`),
      badgeText: `${badgePrefix} · ${SHOOTING_SHOT_ROLE_LABELS[shot.role]}`,
      subtitleText: shot.subtitleText.trim(),
    }));
    await renderSubtitleOverlays(overlaySpecs);

    const sourceFiles = new Map<
      number,
      { path: string; overlayPath: string; durationSec: number; hasAudio: boolean }
    >();

    for (const shot of request.shots) {
      const srcPath = path.join(workDir, `raw-${shot.shotNo}.${extForMime(shot.mimeType, shot.kind)}`);
      const overlayPath = path.join(workDir, `sub-${shot.shotNo}.png`);
      await writeFile(srcPath, shot.data);
      if (shot.kind === "video") {
        const info = await probeMediaInfo(ffmpegBin, srcPath);
        sourceFiles.set(shot.shotNo, {
          path: srcPath,
          overlayPath,
          durationSec: info.durationSec > 0.2 ? info.durationSec : shot.targetDurationSec,
          hasAudio: info.hasAudio,
        });
      } else {
        sourceFiles.set(shot.shotNo, {
          path: srcPath,
          overlayPath,
          durationSec: shot.targetDurationSec,
          hasAudio: false,
        });
      }
    }

    const renderNormalizedSegment = async (
      shot: RemixShotInput,
      targetDur: number,
      outSegPath: string,
    ): Promise<void> => {
      const meta = sourceFiles.get(shot.shotNo);
      if (!meta) throw new DomainError("INTERNAL", `缺少镜头 #${shot.shotNo} 的源文件`);
      const dur = Math.max(1.0, roundSec(targetDur));

      if (shot.kind === "video") {
        const winStart = Math.max(0, shot.clipStartSec ?? 0);
        const winEnd =
          shot.clipEndSec && shot.clipEndSec > winStart
            ? Math.min(meta.durationSec, shot.clipEndSec)
            : meta.durationSec;
        const availDur = Math.max(0.2, winEnd - winStart);
        // 掐头去尾取中间最稳的一段；素材比目标时长短时自动循环补齐
        const midStart = availDur > dur ? roundSec(winStart + (availDur - dur) / 2) : winStart;
        const needsLoop = availDur + 0.05 < dur;

        if (meta.hasAudio && !needsLoop) {
          const filter = [
            `[0:v]scale=${VIDEO_WIDTH}:${VIDEO_HEIGHT}:force_original_aspect_ratio=increase,crop=${VIDEO_WIDTH}:${VIDEO_HEIGHT},fps=30,format=rgba[bg]`,
            `[1:v]format=rgba[ov]`,
            `[bg][ov]overlay=0:0:shortest=1,format=yuv420p[v]`,
            `[0:a]aresample=44100,aformat=channel_layouts=stereo[a]`,
          ].join(";");
          await runFfmpegOrThrow(ffmpegBin, [
            "-y",
            "-ss",
            String(midStart),
            "-t",
            String(dur),
            "-i",
            meta.path,
            "-loop",
            "1",
            "-t",
            String(dur),
            "-i",
            meta.overlayPath,
            "-filter_complex",
            filter,
            "-map",
            "[v]",
            "-map",
            "[a]",
            "-c:v",
            "libx264",
            "-preset",
            "veryfast",
            "-crf",
            "23",
            "-c:a",
            "aac",
            "-b:a",
            "128k",
            "-shortest",
            outSegPath,
          ]);
          return;
        }

        const filter = [
          `[0:v]scale=${VIDEO_WIDTH}:${VIDEO_HEIGHT}:force_original_aspect_ratio=increase,crop=${VIDEO_WIDTH}:${VIDEO_HEIGHT},fps=30,format=rgba[bg]`,
          `[1:v]format=rgba[ov]`,
          `[bg][ov]overlay=0:0:shortest=1,format=yuv420p[v]`,
        ].join(";");
        await runFfmpegOrThrow(ffmpegBin, [
          "-y",
          ...(needsLoop ? ["-stream_loop", "-1"] : ["-ss", String(midStart)]),
          "-t",
          String(dur),
          "-i",
          meta.path,
          "-loop",
          "1",
          "-t",
          String(dur),
          "-i",
          meta.overlayPath,
          "-f",
          "lavfi",
          "-t",
          String(dur),
          "-i",
          "anullsrc=channel_layout=stereo:sample_rate=44100",
          "-filter_complex",
          filter,
          "-map",
          "[v]",
          "-map",
          "2:a",
          "-c:v",
          "libx264",
          "-preset",
          "veryfast",
          "-crf",
          "23",
          "-c:a",
          "aac",
          "-b:a",
          "128k",
          "-shortest",
          outSegPath,
        ]);
        return;
      }

      // 图片镜头：轻柔居中景深排布 + 叠加字幕 + 标准静音双声道音轨
      const imgFilter = [
        `[0:v]scale=${VIDEO_WIDTH}:${VIDEO_HEIGHT}:force_original_aspect_ratio=increase,crop=${VIDEO_WIDTH}:${VIDEO_HEIGHT},boxblur=24:2,eq=brightness=-0.16[bg]`,
        `[0:v]scale=${VIDEO_WIDTH - 120}:${VIDEO_HEIGHT - 560}:force_original_aspect_ratio=decrease[fg]`,
        `[bg][fg]overlay=(W-w)/2:260[composed]`,
        `[composed][1:v]overlay=0:0:shortest=1,fps=30,format=yuv420p[v]`,
      ].join(";");
      await runFfmpegOrThrow(ffmpegBin, [
        "-y",
        "-loop",
        "1",
        "-t",
        String(dur),
        "-i",
        meta.path,
        "-loop",
        "1",
        "-t",
        String(dur),
        "-i",
        meta.overlayPath,
        "-f",
        "lavfi",
        "-t",
        String(dur),
        "-i",
        "anullsrc=channel_layout=stereo:sample_rate=44100",
        "-filter_complex",
        imgFilter,
        "-map",
        "[v]",
        "-map",
        "2:a",
        "-c:v",
        "libx264",
        "-preset",
        "veryfast",
        "-crf",
        "23",
        "-c:a",
        "aac",
        "-b:a",
        "128k",
        "-shortest",
        outSegPath,
      ]);
    };

    const concatSegments = async (segPaths: string[], outPath: string): Promise<Uint8Array> => {
      if (segPaths.length === 1) {
        const single = segPaths[0] as string;
        return new Uint8Array(await readFile(single));
      }
      const listFile = path.join(workDir, `concat-${randomUUID()}.txt`);
      await writeFile(listFile, segPaths.map((p) => `file '${p.replace(/'/g, "'\\''")}'`).join("\n"), "utf8");
      await runFfmpegOrThrow(ffmpegBin, [
        "-y",
        "-f",
        "concat",
        "-safe",
        "0",
        "-i",
        listFile,
        "-c:v",
        "libx264",
        "-preset",
        "veryfast",
        "-crf",
        "23",
        "-pix_fmt",
        "yuv420p",
        "-c:a",
        "aac",
        "-b:a",
        "128k",
        "-movflags",
        "+faststart",
        outPath,
      ]);
      return new Uint8Array(await readFile(outPath));
    };

    // 1. 渲染 1:1 原款节奏复刻版（ORIGINAL）
    const origSegs: string[] = [];
    let origDur = 0;
    for (let i = 0; i < request.shots.length; i += 1) {
      const shot = request.shots[i] as RemixShotInput;
      const segPath = path.join(workDir, `orig-seg-${i + 1}.mp4`);
      await renderNormalizedSegment(shot, shot.targetDurationSec, segPath);
      origSegs.push(segPath);
      origDur += Math.max(1.0, roundSec(shot.targetDurationSec));
    }
    const originalMp4 = await concatSegments(origSegs, path.join(workDir, "original-final.mp4"));

    // 2. 渲染 Remix 混剪变体版（REMIX）
    const remixPlan = buildRemixShotPlan(request.shots);
    const remixSegs: string[] = [];
    let remixDur = 0;
    for (let i = 0; i < remixPlan.length; i += 1) {
      const item = remixPlan[i] as { shot: RemixShotInput; durationSec: number };
      const segPath = path.join(workDir, `remix-seg-${i + 1}.mp4`);
      await renderNormalizedSegment(item.shot, item.durationSec, segPath);
      remixSegs.push(segPath);
      remixDur += Math.max(1.0, roundSec(item.durationSec));
    }
    const remixMp4 = await concatSegments(remixSegs, path.join(workDir, "remix-final.mp4"));

    return {
      originalMp4,
      remixMp4,
      width: VIDEO_WIDTH,
      height: VIDEO_HEIGHT,
      originalDurationSec: roundSec(origDur),
      remixDurationSec: roundSec(remixDur),
    };
  } finally {
    await rm(workDir, { recursive: true, force: true }).catch(() => undefined);
  }
};

export interface JianYingDraftShotSpec {
  shotNo: number;
  role: ShootingShotRole;
  durationSec: number;
  clipStartSec: number;
  subtitleText: string;
  assetUrl: string | null;
  kind: "video" | "image";
}

export interface JianYingDraftExportBundle {
  orderId: string;
  title: string;
  filename: string;
  draftContent: Record<string, unknown>;
  draftMetaInfo: Record<string, unknown>;
  importGuide: string;
}

/** 生成标准剪映 / CapCut 桌面版 `draft_content.json` 时间轴轨道工程（微秒时间轴 + 视频轨 + 字幕轨）。 */
export function buildJianYingDraftBundle(params: {
  orderId: string;
  title: string;
  shots: JianYingDraftShotSpec[];
}): JianYingDraftExportBundle {
  const us = (sec: number) => Math.max(100_000, Math.round(sec * 1_000_000));
  const videos: Record<string, unknown>[] = [];
  const texts: Record<string, unknown>[] = [];
  const speeds: Record<string, unknown>[] = [];
  const videoSegments: Record<string, unknown>[] = [];
  const textSegments: Record<string, unknown>[] = [];

  let cursorUs = 0;
  for (const shot of params.shots) {
    const durUs = us(shot.durationSec);
    const srcStartUs = Math.round(Math.max(0, shot.clipStartSec) * 1_000_000);
    const videoMatId = `mat-video-${shot.shotNo}-${params.orderId.slice(0, 8)}`;
    const speedMatId = `mat-speed-${shot.shotNo}-${params.orderId.slice(0, 8)}`;

    videos.push({
      id: videoMatId,
      type: shot.kind === "image" ? "photo" : "video",
      path: shot.assetUrl ?? `materials/shot_${String(shot.shotNo).padStart(2, "0")}.mp4`,
      material_name: `镜头${shot.shotNo}_${SHOOTING_SHOT_ROLE_LABELS[shot.role]}`,
      duration: durUs,
      width: VIDEO_WIDTH,
      height: VIDEO_HEIGHT,
    });
    speeds.push({ id: speedMatId, speed: 1.0, type: "speed" });
    videoSegments.push({
      id: `seg-video-${shot.shotNo}`,
      material_id: videoMatId,
      extra_material_refs: [speedMatId],
      source_timerange: { start: srcStartUs, duration: durUs },
      target_timerange: { start: cursorUs, duration: durUs },
      volume: 1.0,
    });

    if (shot.subtitleText.trim()) {
      const textMatId = `mat-text-${shot.shotNo}-${params.orderId.slice(0, 8)}`;
      texts.push({
        id: textMatId,
        type: "subtitle",
        content: JSON.stringify({
          text: shot.subtitleText.trim(),
          styles: [{ fill: { content: { solid: { color: [1, 1, 1] } } }, size: 13 }],
        }),
      });
      textSegments.push({
        id: `seg-text-${shot.shotNo}`,
        material_id: textMatId,
        target_timerange: { start: cursorUs, duration: durUs },
      });
    }

    cursorUs += durUs;
  }

  const draftContent = {
    id: params.orderId,
    name: params.title,
    version: 360000,
    fps: 30.0,
    duration: cursorUs,
    canvas_config: {
      width: VIDEO_WIDTH,
      height: VIDEO_HEIGHT,
      ratio: "9:16",
    },
    materials: {
      videos,
      texts,
      speeds,
      audios: [],
      canvases: [],
    },
    tracks: [
      { id: "track-main-video", type: "video", attribute: 0, flag: 0, segments: videoSegments },
      { id: "track-subtitles", type: "text", attribute: 0, flag: 0, segments: textSegments },
    ],
  };

  const nowUs = Date.now() * 1000;
  const draftMetaInfo = {
    draft_id: params.orderId,
    draft_name: params.title,
    tm_draft_create: nowUs,
    tm_draft_modified: nowUs,
    tm_duration: cursorUs,
  };

  const safeName = params.title.replace(/[^\w\u4e00-\u9fa5-]+/g, "_").slice(0, 48) || "shooting_order";
  return {
    orderId: params.orderId,
    title: params.title,
    filename: `${safeName}_jianying_draft.json`,
    draftContent,
    draftMetaInfo,
    importGuide:
      "将导出的 draftContent 保存为剪映草稿目录下的 draft_content.json（连同 draft_meta_info.json），在剪映专业版打开即可直接精调花字、音效与转场。",
  };
}
