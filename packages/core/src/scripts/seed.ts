// 种子数据入口：品牌、产品事实、关键词、知识、渠道账号，以及试用账号。可重复执行。
// pnpm db:seed
import { closeDb } from "@geo-platform/db";
import { getCore } from "../index.ts";
import { seedCatalog, seedEmployees } from "./seed-data.ts";

try {
  await seedCatalog();
  console.log("✓ 品牌与产品资料（演示数据，上线前替换）");
  await seedEmployees(getCore());
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
} finally {
  await closeDb();
}
