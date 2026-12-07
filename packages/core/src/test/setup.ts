// 集成测试环境：在目标库旁边建一个独立的测试库（库名加 _test），跑真实迁移，每个用例前清空全部表。
// 没有数据库时测试直接失败而不是被跳过：状态机、权限和幂等只有对着真实库才算验证过。

import { closeDb, getDb } from "@geo-platform/db";
import { migrateDatabase } from "@geo-platform/db/migrations";
import { Pool } from "pg";
import { afterAll, beforeAll, beforeEach } from "vitest";
import { truncateAllTables } from "./helpers.ts";

// @geo-platform/config 在导入时已把仓库根目录的 .env 读进环境变量。
const sourceUrl = process.env.DATABASE_URL;
if (!sourceUrl) {
  throw new Error("集成测试需要数据库：复制 .env.example 为 .env，并执行 docker-compose up -d");
}

const testUrl = new URL(sourceUrl);
testUrl.pathname = `${testUrl.pathname}_test`;
process.env.DATABASE_URL = testUrl.toString();
const testName = testUrl.pathname.slice(1);

async function ensureDatabase(): Promise<void> {
  const maintenance = new URL(testUrl);
  maintenance.pathname = "/postgres";
  const pool = new Pool({ connectionString: maintenance.toString(), max: 1 });
  try {
    const { rowCount } = await pool.query("select 1 from pg_database where datname = $1", [testName]);
    if (rowCount === 0) {
      await pool.query(`create database "${testName}"`);
    }
  } catch (error) {
    // 并发启动时另一个进程可能刚好建了同名库。
    if ((error as { code?: string }).code !== "42P04") throw error;
  } finally {
    await pool.end();
  }
}

beforeAll(async () => {
  await ensureDatabase();
  await migrateDatabase(getDb());
});

beforeEach(async () => {
  await truncateAllTables(getDb());
});

afterAll(async () => {
  await closeDb();
});
