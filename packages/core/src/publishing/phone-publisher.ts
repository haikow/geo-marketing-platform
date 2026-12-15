// 真机发帖驱动器（调用已配置的本机 instaHub `post` 子命令）：
// 仅在有发帖资格的员工确认发布并生成锁定的发布任务后由 core 调用。
// 支持两种模式：
// 1. dry_run_stay（--stay）：推送锁定素材、英文文案、标签与专属 ?src= 短链到手机应用，自动填好并停在发布确认页；
// 2. publish（--publish）：受 instaHub 防封号频率限制保护，在手机上完成点击发布并返回真实状态、截图与原帖链接（permalink）。

import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { DomainError, type PhonePublishMode } from "@geo-platform/shared";
import { assertInstaHubScriptExists, buildInstaHubEnv } from "../usb-phone-lock.ts";

export const PHONE_PUBLISHABLE_PLATFORMS = ["instagram", "x", "youtube"] as const;
export type PhonePublishablePlatform = (typeof PHONE_PUBLISHABLE_PLATFORMS)[number];

export function isPhonePublishablePlatform(platform: string): platform is PhonePublishablePlatform {
  return (PHONE_PUBLISHABLE_PLATFORMS as readonly string[]).includes(platform.toLowerCase());
}

export interface PhonePublishMedia {
  bytes: Uint8Array;
  mimeType: string;
  extension: string;
}

export interface PhonePublishRequest {
  instaHubDir: string;
  platform: PhonePublishablePlatform;
  mode: PhonePublishMode;
  caption: string;
  hashtags: string[];
  media: PhonePublishMedia | null;
}

export interface PhonePublishOutput {
  instaHubTaskId: string;
  state: "dry_run" | "published" | "submitted" | "failed" | "unknown";
  detail: string;
  permalink: string | null;
  screenshotPath: string | null;
}

export type PhonePublisher = (request: PhonePublishRequest) => Promise<PhonePublishOutput>;

const PUBLISH_TIMEOUT_MS = 180_000;

interface InstaHubPostStatusJson {
  task_id?: string;
  state?: string;
  detail?: string;
  permalink?: string;
  screenshot?: string;
}

export const defaultPhonePublisher: PhonePublisher = async (
  request: PhonePublishRequest,
): Promise<PhonePublishOutput> => {
  const scriptPath = await assertInstaHubScriptExists(request.instaHubDir);
  const env = buildInstaHubEnv();
  const tempPrefix = path.join(/* turbopackIgnore: true */ os.tmpdir(), "geo-phone-post-");
  const workDir = await mkdtemp(tempPrefix);

  try {
    const captionPath = path.join(/* turbopackIgnore: true */ workDir, "caption.txt");
    await writeFile(captionPath, request.caption, "utf8");

    const args: string[] = [
      scriptPath,
      "--platform",
      request.platform,
      "post",
      "--caption-file",
      captionPath,
    ];
    if (request.hashtags.length > 0) {
      args.push("--hashtags", request.hashtags.join(","));
    }
    if (request.media) {
      const ext = request.media.extension.startsWith(".")
        ? request.media.extension
        : `.${request.media.extension}`;
      const mediaPath = path.join(/* turbopackIgnore: true */ workDir, `locked_media${ext}`);
      await writeFile(mediaPath, request.media.bytes);
      args.push("--media", mediaPath);
    }
    if (request.mode === "publish") {
      args.push("--publish");
    } else {
      args.push("--stay");
    }

    const { code, stdout, stderr } = await new Promise<{
      code: number | null;
      stdout: string;
      stderr: string;
    }>((resolve, reject) => {
      const pythonBin = "python3";
      const child = spawn(/* turbopackIgnore: true */ pythonBin, args, {
        cwd: request.instaHubDir,
        env,
        stdio: ["ignore", "pipe", "pipe"],
      });
      let out = "";
      let err = "";
      const timer = setTimeout(() => {
        child.kill("SIGKILL");
        reject(
          new DomainError(
            "CONFLICT",
            "手机端发帖操作超过 180 秒未完成，请查看手机屏幕是否卡在系统权限弹窗或锁屏界面",
          ),
        );
      }, PUBLISH_TIMEOUT_MS);

      child.stdout.setEncoding("utf8");
      child.stderr.setEncoding("utf8");
      child.stdout.on("data", (chunk: string) => {
        out += chunk;
      });
      child.stderr.on("data", (chunk: string) => {
        err += chunk;
      });
      child.on("error", (failure) => {
        clearTimeout(timer);
        reject(new DomainError("INTERNAL", `启动 python3 调用 instaHub post 失败：${failure.message}`));
      });
      child.on("close", (exitCode) => {
        clearTimeout(timer);
        resolve({ code: exitCode, stdout: out, stderr: err });
      });
    });

    const combined = `${stdout}\n${stderr}`;
    // 优先读取 instahub.py 落盘的 out/post/<task_id>.json 状态文件，拿到精确 state、permalink 与截图路径
    const statusMatch = /状态:\s*(.+\.json)/i.exec(stdout) ?? /\[([0-9a-f]{8,12})\]/i.exec(stdout);
    let statusFile: string | null = null;
    if (statusMatch?.[1]) {
      statusFile = statusMatch[1].endsWith(".json")
        ? statusMatch[1].trim()
        : path.join(/* turbopackIgnore: true */ request.instaHubDir, "out", "post", `${statusMatch[1]}.json`);
    }

    if (statusFile) {
      try {
        const rawStatus = JSON.parse(
          await readFile(/* turbopackIgnore: true */ statusFile, "utf8"),
        ) as InstaHubPostStatusJson;
        const state =
          rawStatus.state === "dry_run" ||
          rawStatus.state === "published" ||
          rawStatus.state === "submitted" ||
          rawStatus.state === "failed"
            ? rawStatus.state
            : "unknown";
        if (state === "failed" || state === "unknown") {
          throw new DomainError(
            "CONFLICT",
            `手机端发帖未成功：${rawStatus.detail || "请查看手机当前画面后重试"}`,
          );
        }
        return {
          instaHubTaskId: rawStatus.task_id ?? "unknown",
          state,
          detail: rawStatus.detail ?? "",
          permalink:
            typeof rawStatus.permalink === "string" && /^https?:\/\//i.test(rawStatus.permalink)
              ? rawStatus.permalink.trim()
              : null,
          screenshotPath: typeof rawStatus.screenshot === "string" ? rawStatus.screenshot : null,
        };
      } catch (err) {
        if (err && typeof err === "object" && "code" in err) throw err;
      }
    }

    // 未生成 task.json 时（例如防封号频率限制直接拦截退出：间隔不足 30 分钟或当日已满 3 条）
    const cleanMsg = combined
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)
      .slice(-4)
      .join(" ");
    if (/间隔|小时内已发|节奏|频率/.test(cleanMsg)) {
      throw new DomainError("RATE_LIMITED", `触发 instaHub 防封号发帖频率保护：${cleanMsg}`);
    }
    throw new DomainError(
      "CONFLICT",
      `手机端发帖未能启动（退出码 ${code ?? "未知"}）${cleanMsg ? `：${cleanMsg}` : "，请检查 USB 手机连接状态"}`,
    );
  } finally {
    await rm(workDir, { recursive: true, force: true }).catch(() => {});
  }
};
