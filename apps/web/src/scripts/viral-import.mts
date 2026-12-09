// 爆款库的命令行导入：读 instaHub 的导出目录，把帖子、达人和已经下载好的图片、视频导入爆款库。
// 放在网页工程里，是因为它要复制媒体文件：用的是网页同一个素材目录（ASSET_DIR），网页才读得到。
//
//   pnpm viral:import [--dir 路径]      不带 --dir 时读保存好的目录（或环境变量 INSTAHUB_DIR）
//
// 以系统身份执行并留痕，输出 JSON。只读取采集工具已经导出的文件，不替它采集或下载。

import { randomUUID } from "node:crypto";
import { attachAssetStore, getCore, systemActor } from "@geo-platform/core";
import { closeDb } from "@geo-platform/db";
import { isDomainError } from "@geo-platform/shared";
import { getAssetStore } from "../lib/server/asset-store.ts";

const USAGE = `用法：pnpm viral:import [--dir 路径]
  --dir  instaHub 的 pc 目录（里面有 out 和 media）。不带时读管理员在页面上保存的目录，或环境变量 INSTAHUB_DIR。`;

/** --dir 路径 或 --dir=路径 */
function dirArg(argv: readonly string[]): string | undefined {
  const equals = argv.find((token) => token.startsWith("--dir="));
  if (equals) return equals.slice("--dir=".length);
  const index = argv.indexOf("--dir");
  const value = index < 0 ? undefined : argv[index + 1];
  return value && !value.startsWith("--") ? value : undefined;
}

try {
  const argv = process.argv.slice(2);
  if (argv.includes("--help") || argv[0] === "help") {
    console.log(USAGE);
  } else {
    const dir = dirArg(argv);
    attachAssetStore(getAssetStore());
    const result = await getCore().viral.importFromInstaHub(systemActor(), {
      requestId: randomUUID(),
      ...(dir ? { dir } : {}),
    });
    console.log(JSON.stringify(result, null, 2));
  }
} catch (error) {
  if (isDomainError(error)) {
    console.error(JSON.stringify({ error: { code: error.code, message: error.message } }));
  } else {
    console.error(error instanceof Error ? error.message : error);
  }
  process.exitCode = 1;
} finally {
  await closeDb();
}
