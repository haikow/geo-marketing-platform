// 爆款库与达人候选池的命令行漏斗转化报告：按当前生效规则汇总各平台/关键词的低粉爆款入池率、转化钩子命中率与零产出低效词。
// 供每日定时采集器（collect_geo.py）生成飞书晨报或运维脚本直接读取 JSON。

import { getCore, systemActor } from "@geo-platform/core";
import { closeDb } from "@geo-platform/db";
import { isDomainError } from "@geo-platform/shared";

try {
  const report = await getCore().viral.getFunnelReport(systemActor());
  console.log(JSON.stringify(report, null, 2));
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
