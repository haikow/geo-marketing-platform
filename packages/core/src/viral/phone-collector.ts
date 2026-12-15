// 真机单帖自动开评采集与回传导出器：
// 由运营在爆款详情弹窗一键触发，复用已配置的本机 instaHub 目录与 USB 调试手机打开指定原帖、
// 自动展开评论区并下滑加载数屏评论，随后执行增量 sync + export 落盘到 out/comments.jsonl。
// 测试环境通过 CoreDeps 注入替身，不触碰真实 adb。

import { spawn } from "node:child_process";
import { DomainError, type ViralPlatform } from "@geo-platform/shared";
import { assertInstaHubScriptExists, buildInstaHubEnv } from "../usb-phone-lock.ts";

export interface ViralPhoneCollectRequest {
  instaHubDir: string;
  platform: ViralPlatform;
  externalId: string;
  shortcode: string | null;
  permalink: string | null;
  ownerUsername: string;
  postType: string;
  screens: number;
}

export interface ViralPhoneCollectOutput {
  openedTarget: string;
  commentSheetOpened: boolean;
  newDeviceComments: number;
  summary: string;
}

export type ViralPhoneCollector = (request: ViralPhoneCollectRequest) => Promise<ViralPhoneCollectOutput>;

export interface ViralUrlIngestRequest {
  instaHubDir: string;
  platform: ViralPlatform;
  url: string;
  targetSpec: string;
  externalIdHint: string | null;
  openComments: boolean;
  downloadMedia: boolean;
}

export interface ViralUrlIngestOutput {
  platform: ViralPlatform;
  openedTarget: string;
  externalIdHint: string | null;
  summary: string;
}

export type ViralUrlIngestor = (request: ViralUrlIngestRequest) => Promise<ViralUrlIngestOutput>;

/** 从用户粘贴的任意主流社媒/众筹单帖链接识别平台、instaHub 采集 target 与帖子 ID 提示。 */
export function detectViralUrlTarget(rawUrl: string): {
  platform: ViralPlatform;
  targetSpec: string;
  externalIdHint: string | null;
} {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new DomainError("VALIDATION", "无效的网址格式，请粘贴完整的 http(s) 帖子链接");
  }
  const host = parsed.hostname.toLowerCase();
  const pathname = parsed.pathname;

  if (host.includes("xiaohongshu.com") || host.includes("xhslink.com")) {
    const noteMatch =
      pathname.match(/\/(?:explore|discovery\/item|note)\/([0-9a-f]{24})/i) ??
      rawUrl.match(/\b([0-9a-f]{24})\b/i);
    const noteId = noteMatch?.[1] ?? null;
    return {
      platform: "xiaohongshu",
      targetSpec: noteId ? `note:${noteId}` : rawUrl.trim(),
      externalIdHint: noteId,
    };
  }
  if (host.includes("instagram.com")) {
    const scMatch = pathname.match(/\/(?:p|reel|reels|tv)\/([A-Za-z0-9_-]+)/);
    const shortcode = scMatch?.[1] ?? null;
    return {
      platform: "instagram",
      targetSpec: rawUrl.trim(),
      externalIdHint: shortcode,
    };
  }
  if (host.includes("tiktok.com")) {
    const vidMatch = pathname.match(/\/video\/(\d+)/);
    const videoId = vidMatch?.[1] ?? null;
    return {
      platform: "tiktok",
      targetSpec: rawUrl.trim(),
      externalIdHint: videoId,
    };
  }
  if (host.includes("youtube.com") || host === "youtu.be") {
    let vid: string | null = null;
    if (host === "youtu.be") {
      vid = pathname.replace(/^\/+/, "").split("/")[0] || null;
    } else if (pathname.startsWith("/shorts/")) {
      vid = pathname.slice("/shorts/".length).split("/")[0] || null;
    } else {
      vid = parsed.searchParams.get("v");
    }
    return {
      platform: "youtube",
      targetSpec: vid ? `watch:${vid}` : rawUrl.trim(),
      externalIdHint: vid,
    };
  }
  if (host === "x.com" || host.endsWith(".x.com") || host.includes("twitter.com")) {
    const tweetMatch = pathname.match(/\/status\/(\d+)/);
    return {
      platform: "x",
      targetSpec: rawUrl.trim(),
      externalIdHint: tweetMatch?.[1] ?? null,
    };
  }
  if (host.includes("reddit.com") || host === "redd.it") {
    const postMatch =
      pathname.match(/\/comments\/([a-z0-9]+)/i) ??
      (host === "redd.it" ? pathname.match(/^\/([a-z0-9]+)/i) : null);
    const postId = postMatch?.[1] ?? null;
    return {
      platform: "reddit",
      targetSpec: postId ? `post:${postId}` : rawUrl.trim(),
      externalIdHint: postId,
    };
  }
  if (host.includes("kickstarter.com")) {
    const slugMatch = pathname.match(/\/projects\/[^/]+\/([^/?#]+)/);
    return {
      platform: "kickstarter",
      targetSpec: rawUrl.trim(),
      externalIdHint: slugMatch?.[1] ?? null,
    };
  }
  throw new DomainError(
    "VALIDATION",
    "暂不支持该域名的单链直抓（目前支持小红书、Instagram、TikTok、YouTube、X、Reddit、Kickstarter）",
  );
}

const RESULT_PREFIX = "__GEO_PHONE_COLLECT_JSON__:";
const COLLECT_TIMEOUT_MS = 150_000;

const PYTHON_COLLECT_DRIVER = `
import argparse
import contextlib
import json
import random
import re
import shlex
import subprocess
import sys
import time

import instahub as ih

req = json.loads(sys.argv[1])
plat = req["platform"]
ext_id = (req.get("externalId") or "").strip()
shortcode = (req.get("shortcode") or "").strip()
permalink = (req.get("permalink") or "").strip()
owner = (req.get("ownerUsername") or "").strip()
post_type = (req.get("postType") or "").strip().upper()
screens = max(1, min(8, int(req.get("screens") or 3)))

if plat == "reddit":
    target_spec = f"post:{ext_id}" if ext_id else permalink
    if not target_spec:
        print(json.dumps({"ok": False, "error": "该 Reddit 帖子缺少帖子 ID 与原帖链接"}, ensure_ascii=False))
        sys.exit(0)
    with contextlib.redirect_stdout(sys.stderr):
        ih.ensure_dirs()
        _, before_c = ih.local_counts()
        ih.browse_reddit_target(target_spec, screens=1, open_comments=True)
        ih.cmd_export(argparse.Namespace(platform=None, via=None, days=None, types=None, include_ads=False))
        _, after_c = ih.local_counts()
        added = max(0, after_c - before_c)
    print("__GEO_PHONE_COLLECT_JSON__:" + json.dumps({
        "ok": True,
        "openedTarget": permalink or target_spec,
        "commentSheetOpened": True,
        "newDeviceComments": added,
        "summary": f"PC 直连 Arctic Shift 已拉取 Reddit 完整嵌套评论树（本次新增评论 {added} 条）",
    }, ensure_ascii=False))
    sys.exit(0)

if plat == "kickstarter":
    target_spec = permalink or (f"slug:{shortcode}" if shortcode else "")
    if not target_spec:
        print(json.dumps({"ok": False, "error": "该 Kickstarter 项目缺少原项目链接与 slug，无法拉取留言"}, ensure_ascii=False))
        sys.exit(0)
    with contextlib.redirect_stdout(sys.stderr):
        ih.ensure_dirs()
        _, before_c = ih.local_counts()
        ih.browse_kickstarter_target(target_spec, screens=1, open_comments=True, comments_all=True)
        ih.cmd_export(argparse.Namespace(platform=None, via=None, days=None, types=None, include_ads=False))
        _, after_c = ih.local_counts()
        added = max(0, after_c - before_c)
    print("__GEO_PHONE_COLLECT_JSON__:" + json.dumps({
        "ok": True,
        "openedTarget": permalink or target_spec,
        "commentSheetOpened": True,
        "newDeviceComments": added,
        "summary": f"PC 端 agent-browser-cli 已拉取 Kickstarter 项目完整留言与发起人回复（本次新增留言 {added} 条）",
    }, ensure_ascii=False))
    sys.exit(0)

state_proc = subprocess.run(["adb", "get-state"], capture_output=True, text=True)
if state_proc.returncode != 0 or state_proc.stdout.strip() != "device":
    detail = (state_proc.stderr or state_proc.stdout or "未连接设备").strip()
    print(json.dumps({"ok": False, "error": f"未检测到已连接并开启 USB 调试的采集手机（{detail}）"}, ensure_ascii=False))
    sys.exit(0)

with contextlib.redirect_stdout(sys.stderr):
    ih.ensure_dirs()
    pwr = ih.sh("dumpsys power", check=False)
    if "mWakefulness=Asleep" in pwr or "Display Power: state=OFF" in pwr:
        ih.sh("input keyevent KEYCODE_WAKEUP", check=False)
        time.sleep(1.0)
        ih.sh("wm dismiss-keyguard", check=False)
        time.sleep(0.8)

    w, h = ih.screen_size()
    _, before_c = ih.local_counts()
    opened_target = ""
    sheet_opened = False

    def dump_nodes_with_video_pause(pkg):
        nodes = ih.ui_nodes(tries=2, pkg=pkg)
        if nodes is not None:
            return nodes, False
        # 视频全屏播放时 uiautomator 会因界面持续刷新拿不到空闲态；轻触屏幕中部暂停播放即可稳定导出控件树
        ih.sh(f"input tap {w // 2} {int(h * 0.44)}", check=False)
        time.sleep(1.0)
        return ih.ui_nodes(tries=2, pkg=pkg), True

    def find_comment_button(nodes):
        if not nodes:
            return None
        known_rids = {
            "row_feed_button_comment",
            "comment_button",
            "clips_comment_button",
            "feed_comment_button",
            "comment_count",
        }
        for n in nodes:
            rid = (n.get("rid") or "").lower()
            x1, y1, x2, y2 = n["bounds"]
            yc = (y1 + y2) / 2
            if rid in known_rids and 0.10 * h <= yc <= 0.90 * h:
                return n
        for n in nodes:
            desc = (n.get("desc") or "").strip()
            txt = (n.get("text") or "").strip()
            label = f"{desc} {txt}".lower()
            x1, y1, x2, y2 = n["bounds"]
            yc = (y1 + y2) / 2
            if not (0.14 * h <= yc <= 0.91 * h):
                continue
            # 排除底部的“添加评论 / 说点什么 / Add a comment”输入框，免得弹起输入法键盘
            if any(skip in label for skip in ("添加评论", "写评论", "说点什么", "发条评论", "add a comment", "reply to")):
                continue
            if ("评论" in label or "comment" in label) and (x2 - x1) <= 0.45 * w:
                return n
        return None

    def scroll_comment_sheet(count):
        sx = w // 2
        sy1 = int(h * 0.78)
        sy2 = int(h * 0.34)
        for _ in range(count):
            ih.sh(f"input swipe {sx} {sy1} {sx} {sy2} {random.randint(240, 360)}", check=False)
            time.sleep(random.uniform(1.9, 2.7))

    if plat == "instagram":
        target_url = permalink or (f"https://www.instagram.com/p/{shortcode}/" if shortcode else "")
        if not target_url:
            raise RuntimeError("该 Instagram 帖子缺少原帖链接与短码，无法在手机上直达")
        opened_target = target_url
        ih.sh(f"am start -a android.intent.action.VIEW -d {shlex.quote(target_url)} {ih.IG_PKG}")
        time.sleep(6.2)
        nodes, _ = dump_nodes_with_video_pause(ih.IG_PKG)
        btn = find_comment_button(nodes)
        if btn is None:
            # 图文长帖首屏可能只露出大图，评论图标在图下方：轻滑半屏后再找一次
            in_reels = "clips_viewer_container" in ih.top_view_ids()
            if not in_reels:
                ih.sh(f"input swipe {w // 2} {int(h * 0.72)} {w // 2} {int(h * 0.42)} 260", check=False)
                time.sleep(1.5)
                nodes = ih.ui_nodes(tries=2, pkg=ih.IG_PKG)
                btn = find_comment_button(nodes)
        if btn is not None:
            x1, y1, x2, y2 = btn["bounds"]
            ih.sh(f"input tap {(x1 + x2) // 2} {(y1 + y2) // 2}", check=False)
            sheet_opened = True
            time.sleep(2.8)
            scroll_comment_sheet(screens)
            ih.sh("input keyevent KEYCODE_BACK", check=False)
            time.sleep(1.0)
        else:
            scroll_comment_sheet(max(1, screens - 1))
        time.sleep(2.0)
        ih.cmd_sync(argparse.Namespace(force=False, platform="instagram"))

    elif plat == "tiktok":
        target_url = permalink or (f"https://www.tiktok.com/@{owner}/video/{ext_id}" if owner and ext_id else "")
        if not target_url:
            raise RuntimeError("该 TikTok 视频缺少原帖链接，无法在手机上直达")
        opened_target = target_url
        ih.sh(f"am start -a android.intent.action.VIEW -d {shlex.quote(target_url)} {ih.TT_PKG}")
        time.sleep(5.8)
        nodes, _ = dump_nodes_with_video_pause(ih.TT_PKG)
        btn = find_comment_button(nodes)
        if btn is not None:
            x1, y1, x2, y2 = btn["bounds"]
            ih.sh(f"input tap {(x1 + x2) // 2} {(y1 + y2) // 2}", check=False)
            sheet_opened = True
            time.sleep(2.8)
            scroll_comment_sheet(screens)
            ih.sh("input keyevent KEYCODE_BACK", check=False)
            time.sleep(1.0)
        time.sleep(2.2)
        ih.cmd_sync(argparse.Namespace(force=False, platform="tiktok"))

    elif plat == "xiaohongshu":
        target_spec = f"note:{ext_id}" if ext_id else permalink
        if not target_spec:
            raise RuntimeError("该小红书笔记缺少笔记 ID 与链接，无法在手机上直达")
        durl, _, _ = ih.xhs_target_url(target_spec)
        opened_target = durl or target_spec
        ih.sh(f"am start -a android.intent.action.VIEW -d {shlex.quote(opened_target)} {ih.XHS_PKG}")
        time.sleep(4.8)
        if post_type == "VIDEO":
            nodes, _ = dump_nodes_with_video_pause(ih.XHS_PKG)
            btn = find_comment_button(nodes)
            if btn is not None:
                x1, y1, x2, y2 = btn["bounds"]
                ih.sh(f"input tap {(x1 + x2) // 2} {(y1 + y2) // 2}", check=False)
                sheet_opened = True
                time.sleep(2.5)
                scroll_comment_sheet(screens)
                ih.sh("input keyevent KEYCODE_BACK", check=False)
                time.sleep(1.0)
            else:
                for _ in range(screens + 1):
                    ih.xhs_human_swipe(w, h)
                    time.sleep(random.uniform(1.6, 2.5))
        else:
            # 图文笔记正文下方紧接评论列表，拟人下滑即可连续触发 note/comment/list
            sheet_opened = True
            for _ in range(screens + 1):
                ih.xhs_human_swipe(w, h)
                time.sleep(random.uniform(1.6, 2.5))
        time.sleep(2.0)
        ih.cmd_sync(argparse.Namespace(force=False, platform="xiaohongshu"))

    elif plat == "x":
        target_url = permalink or (f"https://x.com/{owner}/status/{ext_id}" if owner and ext_id else "")
        if not target_url:
            raise RuntimeError("该 X 推文缺少原帖链接，无法在手机上直达")
        opened_target = target_url
        ih.sh(f"am start -a android.intent.action.VIEW -d {shlex.quote(target_url)} {ih.X_PKG}")
        time.sleep(5.0)
        sheet_opened = True
        scroll_comment_sheet(screens)
        time.sleep(2.2)
        ih.cmd_sync(argparse.Namespace(force=False, platform="x"))

    elif plat == "youtube":
        target_spec = permalink or (f"watch:{ext_id}" if ext_id else "")
        if not target_spec:
            raise RuntimeError("该 YouTube 视频缺少链接，无法在手机上直达")
        durl, _, _ = ih.youtube_target_url(target_spec)
        opened_target = durl or target_spec
        ih.sh(f"am start -a android.intent.action.VIEW -d {shlex.quote(opened_target)} {ih.YT_PKG}")
        time.sleep(5.0)
        if ih.maybe_open_youtube_comments_panel(w, h):
            sheet_opened = True
        scroll_comment_sheet(screens)
        time.sleep(2.2)
        ih.cmd_sync(argparse.Namespace(force=False, platform="youtube"))

    else:
        raise RuntimeError(f"暂不支持通过 instaHub 自动打开 {plat} 平台的评论区")

    ih.cmd_export(argparse.Namespace(platform=None, via=None, days=None, types=None, include_ads=False))
    _, after_c = ih.local_counts()
    added = max(0, after_c - before_c)

print("__GEO_PHONE_COLLECT_JSON__:" + json.dumps({
    "ok": True,
    "openedTarget": opened_target,
    "commentSheetOpened": sheet_opened,
    "newDeviceComments": added,
    "summary": f"手机已打开原帖并采集评论区（本次手机新增回传记录 {added} 条）",
}, ensure_ascii=False))
`;

export const defaultViralPhoneCollector: ViralPhoneCollector = async (
  request: ViralPhoneCollectRequest,
): Promise<ViralPhoneCollectOutput> => {
  await assertInstaHubScriptExists(request.instaHubDir);
  const env = buildInstaHubEnv();
  const payload = JSON.stringify(request);

  return new Promise<ViralPhoneCollectOutput>((resolve, reject) => {
    const pythonBin = "python3";
    const child = spawn(/* turbopackIgnore: true */ pythonBin, ["-c", PYTHON_COLLECT_DRIVER, payload], {
      cwd: request.instaHubDir,
      env,
      stdio: ["ignore", "pipe", "pipe"],
    });

    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(
        new DomainError("CONFLICT", "手机采评超过 150 秒未完成，请检查手机屏幕是否停留在弹窗或锁屏界面"),
      );
    }, COLLECT_TIMEOUT_MS);

    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk: string) => {
      stderr += chunk;
    });

    child.on("error", (err) => {
      clearTimeout(timer);
      reject(new DomainError("INTERNAL", `启动 python3 调用 instaHub 失败：${err.message}`));
    });

    child.on("close", (code) => {
      clearTimeout(timer);
      const lines = stdout
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean);
      const markerLine = [...lines].reverse().find((line) => line.startsWith(RESULT_PREFIX));
      const rawJson = markerLine ? markerLine.slice(RESULT_PREFIX.length) : lines.at(-1);

      if (rawJson) {
        try {
          const parsed = JSON.parse(rawJson) as
            | ({ ok: true } & ViralPhoneCollectOutput)
            | { ok: false; error?: string };
          if (parsed.ok) {
            resolve({
              openedTarget: parsed.openedTarget,
              commentSheetOpened: parsed.commentSheetOpened,
              newDeviceComments: parsed.newDeviceComments,
              summary: parsed.summary,
            });
            return;
          }
          reject(new DomainError("CONFLICT", parsed.error || "手机端评论采集未成功，请检查 USB 连接"));
          return;
        } catch {
          // 落到下方统一错误提取
        }
      }

      const detail = (stderr || stdout).trim().split(/\r?\n/).slice(-5).join(" / ");
      reject(
        new DomainError(
          "CONFLICT",
          `手机端评论采集失败（退出码 ${code ?? "未知"}）${detail ? `：${detail}` : ""}`,
        ),
      );
    });
  });
};

const INGEST_RESULT_PREFIX = "__GEO_URL_INGEST_JSON__:";
const INGEST_TIMEOUT_MS = 210_000;

const PYTHON_URL_INGEST_DRIVER = `
import json
import subprocess
import sys

req = json.loads(sys.argv[1])
plat = req["platform"]
target = req["targetSpec"]
open_comments = bool(req.get("openComments", True))
download_media = bool(req.get("downloadMedia", True))

def run_ih(args):
    cmd = [sys.executable, "instahub.py", *args]
    proc = subprocess.run(cmd, capture_output=True, text=True)
    if proc.returncode != 0:
        detail = ((proc.stderr or "") + "\\n" + (proc.stdout or "")).strip()[-360:]
        raise RuntimeError(f"执行 {' '.join(args)} 失败: {detail}")
    return proc.stdout

try:
    browse_args = ["--platform", plat, "browse", "--targets", target, "--screens", "2"]
    if open_comments:
        browse_args.append("--open-comments")
    run_ih(browse_args)
    if download_media:
        dl_args = ["--platform", plat, "download", "--any", "--top-n", "30", "--no-manifest"]
        if plat in ("reddit", "kickstarter"):
            dl_args.append("--no-video")
        run_ih(dl_args)
    run_ih(["export"])
    print("${INGEST_RESULT_PREFIX}" + json.dumps({
        "ok": True,
        "platform": plat,
        "openedTarget": target,
        "externalIdHint": req.get("externalIdHint"),
        "summary": f"已通过 instaHub 抓取 [{plat}] 单链内容并完成无水印媒体与评论导出",
    }, ensure_ascii=False))
except Exception as exc:
    print("${INGEST_RESULT_PREFIX}" + json.dumps({
        "ok": False,
        "error": str(exc),
    }, ensure_ascii=False))
`;

export const defaultViralUrlIngestor: ViralUrlIngestor = async (
  request: ViralUrlIngestRequest,
): Promise<ViralUrlIngestOutput> => {
  await assertInstaHubScriptExists(request.instaHubDir);
  const env = buildInstaHubEnv();
  const payload = JSON.stringify(request);

  return new Promise<ViralUrlIngestOutput>((resolve, reject) => {
    const child = spawn(/* turbopackIgnore: true */ "python3", ["-c", PYTHON_URL_INGEST_DRIVER, payload], {
      cwd: request.instaHubDir,
      env,
      stdio: ["ignore", "pipe", "pipe"],
    });

    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new DomainError("CONFLICT", "单链抓取超过 210 秒未完成，请确认手机解锁或网络通畅后重试"));
    }, INGEST_TIMEOUT_MS);

    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk: string) => {
      stderr += chunk;
    });

    child.on("error", (err) => {
      clearTimeout(timer);
      reject(new DomainError("INTERNAL", `启动 python3 单链抓取失败：${err.message}`));
    });

    child.on("close", (code) => {
      clearTimeout(timer);
      const lines = stdout
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter(Boolean);
      const marker = [...lines].reverse().find((l) => l.startsWith(INGEST_RESULT_PREFIX));
      const rawJson = marker ? marker.slice(INGEST_RESULT_PREFIX.length) : null;
      if (rawJson) {
        try {
          const parsed = JSON.parse(rawJson) as
            | ({ ok: true } & ViralUrlIngestOutput)
            | { ok: false; error?: string };
          if (parsed.ok) {
            resolve({
              platform: parsed.platform,
              openedTarget: parsed.openedTarget,
              externalIdHint: parsed.externalIdHint ?? null,
              summary: parsed.summary,
            });
            return;
          }
          reject(new DomainError("CONFLICT", parsed.error || "单帖链接抓取失败"));
          return;
        } catch {
          // fall through
        }
      }
      const detail = (stderr || stdout).trim().split(/\r?\n/).slice(-4).join(" / ");
      reject(
        new DomainError("CONFLICT", `单链抓取失败（退出码 ${code ?? "未知"}）${detail ? `：${detail}` : ""}`),
      );
    });
  });
};
