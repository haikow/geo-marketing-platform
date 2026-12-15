#!/usr/bin/env node
// 本地多端共享常驻启动器（pnpm share）：
// 1. 自动识别本机真实局域网 IP（排除回环与代理虚拟网卡 198.18.x.x）；
// 2. 启动 Cloudflare Tunnel（免费 *.trycloudflare.com 公网 HTTPS 隧道），解析出本次公网地址；
// 3. 自动把局域网地址、公网隧道地址与本地素材目录写入根目录 .env（TRUSTED_ORIGINS / ASSET_DIR）；
// 4. 启动 Next.js standalone 生产网页服务（0.0.0.0:3000）与 Hydrogen 后台生成 worker。

import { spawn } from "node:child_process";
import { constants as fsConstants } from "node:fs";
import { access, cp, readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const webDir = path.join(repoRoot, "apps/web");
const standaloneAppDir = path.join(webDir, ".next/standalone/apps/web");
const standaloneServerJs = path.join(standaloneAppDir, "server.js");
const assetDir = path.join(webDir, ".data/assets");
// biome-ignore lint/suspicious/noUndeclaredEnvVars: 根级常驻共享启动器直接运行，不经过 turbo 缓存
const port = Number(process.env.PORT || 3000);

function detectLanIp() {
  const nets = os.networkInterfaces();
  for (const entries of Object.values(nets)) {
    for (const net of entries ?? []) {
      if (net.family !== "IPv4" || net.internal) continue;
      // 跳过代理 TUN 虚拟网段（如 Clash Fake-IP 198.18.0.0/15）
      if (net.address.startsWith("198.18.") || net.address.startsWith("198.19.")) continue;
      return net.address;
    }
  }
  return null;
}

async function fileExists(target) {
  try {
    await access(target, fsConstants.R_OK);
    return true;
  } catch {
    return false;
  }
}

async function ensureStandaloneBuild() {
  const skipBuild = process.argv.includes("--skip-build") && (await fileExists(standaloneServerJs));
  if (!skipBuild) {
    console.log("[share] 正在构建最新生产包（next build）…");
    await new Promise((resolve, reject) => {
      const nextBin = path.join(webDir, "node_modules/.bin/next");
      const build = spawn(nextBin, ["build", webDir], { cwd: repoRoot, stdio: "inherit" });
      build.on("exit", (code) =>
        code === 0 ? resolve(undefined) : reject(new Error(`next build 失败: ${code}`)),
      );
    });
  }
  await cp(path.join(webDir, ".next/static"), path.join(standaloneAppDir, ".next/static"), {
    recursive: true,
    force: true,
  });
  await cp(path.join(webDir, "public"), path.join(standaloneAppDir, "public"), {
    recursive: true,
    force: true,
  });
}

async function updateEnvFile(entries) {
  const envPath = path.join(repoRoot, ".env");
  const content = (await fileExists(envPath)) ? await readFile(envPath, "utf8") : "";
  const lines = content.split(/\r?\n/);
  const pending = new Map(entries);
  const updated = lines.map((line) => {
    for (const [key, value] of pending) {
      if (line.startsWith(`${key}=`)) {
        pending.delete(key);
        return `${key}=${value}`;
      }
    }
    return line;
  });
  for (const [key, value] of pending) updated.push(`${key}=${value}`);
  const normalized = `${updated.filter((line, idx, arr) => idx < arr.length - 1 || line !== "").join("\n")}\n`;
  await writeFile(envPath, normalized, "utf8");
}

function startQuickTunnelOnce(localPort) {
  return new Promise((resolve, reject) => {
    const child = spawn(
      "cloudflared",
      ["tunnel", "--url", `http://127.0.0.1:${localPort}`, "--no-autoupdate", "--protocol", "http2"],
      {
        cwd: repoRoot,
        env: {
          ...process.env,
          PATH: `${process.env.PATH ?? ""}:/opt/homebrew/bin:/usr/local/bin`,
        },
        stdio: ["ignore", "pipe", "pipe"],
      },
    );

    let resolved = false;
    let errBuf = "";
    const timer = setTimeout(() => {
      if (!resolved) {
        child.kill("SIGTERM");
        reject(new Error("等待 Cloudflare Tunnel 分配公网 HTTPS 地址超时（30s）"));
      }
    }, 30_000);

    const onOutput = (chunk) => {
      const text = chunk.toString();
      errBuf = `${errBuf}\n${text}`.slice(-1500);
      const match = /https:\/\/[a-z0-9-]+\.trycloudflare\.com/i.exec(text);
      if (match && !resolved) {
        resolved = true;
        clearTimeout(timer);
        resolve({ child, publicUrl: match[0] });
      }
    };

    child.stdout.on("data", onOutput);
    child.stderr.on("data", onOutput);
    child.on("error", (err) => {
      clearTimeout(timer);
      reject(new Error(`无法启动 cloudflared（请确认已安装 brew install cloudflared）：${err.message}`));
    });
    child.on("exit", (code) => {
      if (!resolved) {
        clearTimeout(timer);
        const lastLine =
          errBuf
            .split(/\r?\n/)
            .map((l) => l.trim())
            .filter(Boolean)
            .at(-1) ?? "";
        reject(new Error(`cloudflared 退出（${code ?? "未知"}）${lastLine ? `: ${lastLine}` : ""}`));
      }
    });
  });
}

async function startQuickTunnel(localPort) {
  let lastError = null;
  for (let attempt = 1; attempt <= 5; attempt += 1) {
    try {
      return await startQuickTunnelOnce(localPort);
    } catch (error) {
      lastError = error;
      if (attempt < 5 && /429|Tunnelstore|timeout|EOF/i.test(error.message)) {
        console.log(`[share] Cloudflare 共享节点限频，${attempt * 3} 秒后自动重试（${attempt}/5）…`);
        await new Promise((r) => setTimeout(r, attempt * 3000));
        continue;
      }
      throw error;
    }
  }
  throw lastError;
}

async function main() {
  await ensureStandaloneBuild();
  const lanIp = detectLanIp();
  const lanUrl = lanIp ? `http://${lanIp}:${port}` : null;

  console.log("[share] 正在创建 Cloudflare 公网 HTTPS 隧道…");
  const { child: tunnelProc, publicUrl } = await startQuickTunnel(port);

  const origins = [lanUrl, publicUrl, `http://localhost:${port}`].filter(Boolean).join(",");
  await updateEnvFile([
    ["TRUSTED_ORIGINS", origins],
    ["ASSET_DIR", assetDir],
  ]);

  const sharedEnv = {
    ...process.env,
    NODE_ENV: "production",
    HOSTNAME: "0.0.0.0",
    PORT: String(port),
    TRUSTED_ORIGINS: origins,
    ASSET_DIR: assetDir,
  };

  const webProc = spawn(process.execPath, [standaloneServerJs], {
    cwd: standaloneAppDir,
    env: sharedEnv,
    stdio: "inherit",
  });

  const tsxBin = path.join(repoRoot, "apps/worker/node_modules/.bin/tsx");
  const workerProc = spawn(tsxBin, ["src/index.ts"], {
    cwd: path.join(repoRoot, "apps/worker"),
    env: sharedEnv,
    stdio: "inherit",
  });

  console.log("\n======================================================================");
  console.log("  GEO 智能营销中台（生产常驻模式）已启动");
  console.log(`  1. 本机访问：      http://localhost:${port}`);
  if (lanUrl) {
    console.log(`  2. 局域网同事访问：${lanUrl}  （内网看高清视频秒开）`);
  }
  console.log(`  3. 外地老板访问：  ${publicUrl}  （免装软件，手机/电脑直接打开）`);
  console.log("  （按 Ctrl+C 一键停止网页、后台生成与公网隧道）");
  console.log("======================================================================\n");

  let shuttingDown = false;
  const shutdown = () => {
    if (shuttingDown) return;
    shuttingDown = true;
    webProc.kill("SIGTERM");
    workerProc.kill("SIGTERM");
    tunnelProc.kill("SIGTERM");
    setTimeout(() => process.exit(0), 1500).unref();
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

main().catch((error) => {
  console.error("[share] 启动失败：", error.message);
  process.exit(1);
});
