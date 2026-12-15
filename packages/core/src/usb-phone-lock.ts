// 本机 USB 采集/发帖手机的全局互斥锁与 instaHub 运行环境工具。
// 同一台电脑连接的物理手机只有一个屏幕焦点：单帖采评与真机发帖共用这把锁，避免两个动作同时操控手机界面。

import { constants as fsConstants } from "node:fs";
import { access } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { DomainError } from "@geo-platform/shared";

let activePhoneOperation: string | null = null;

export async function withUsbPhoneLock<T>(operationLabel: string, fn: () => Promise<T>): Promise<T> {
  if (activePhoneOperation !== null) {
    throw new DomainError("CONFLICT", `手机正在执行「${activePhoneOperation}」，请等当前手机动作完成后再点`);
  }
  activePhoneOperation = operationLabel;
  try {
    return await fn();
  } finally {
    activePhoneOperation = null;
  }
}

/** 补齐 macOS / Linux 下常见的 adb、python3 与 homebrew 路径，防止后台守护进程 PATH 不完整找不到 adb。 */
export function buildInstaHubEnv(): NodeJS.ProcessEnv {
  const home = os.homedir();
  const extraPaths = [
    path.join(/* turbopackIgnore: true */ home, "Library/Android/sdk/platform-tools"),
    path.join(/* turbopackIgnore: true */ home, "Android/Sdk/platform-tools"),
    "/opt/homebrew/bin",
    "/usr/local/bin",
    "/usr/bin",
    "/bin",
  ];
  const current = process.env.PATH ? process.env.PATH.split(path.delimiter) : [];
  const merged = [...new Set([...current, ...extraPaths])].join(path.delimiter);
  return {
    ...process.env,
    PATH: merged,
    PYTHONUNBUFFERED: "1",
  };
}

/** 校验管理员配置的 instaHub 目录里确实存在 instahub.py。 */
export async function assertInstaHubScriptExists(instaHubDir: string): Promise<string> {
  const scriptPath = path.join(/* turbopackIgnore: true */ instaHubDir, "instahub.py");
  try {
    await access(/* turbopackIgnore: true */ scriptPath, fsConstants.R_OK);
    return scriptPath;
  } catch {
    throw new DomainError(
      "VALIDATION",
      `在已配置的 instaHub 目录（${instaHubDir}）下未找到 instahub.py，请先由管理员在爆款库底部确认目录配置`,
    );
  }
}
