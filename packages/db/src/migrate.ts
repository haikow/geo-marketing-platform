// 程序化迁移的命令行入口：pnpm db:migrate
import { databaseConfig } from "@geo-platform/config";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { migrateDatabase } from "./migrations.ts";

const pool = new Pool({ connectionString: databaseConfig().DATABASE_URL, max: 1 });

try {
  await migrateDatabase(drizzle(pool));
  console.log("迁移完成");
} finally {
  await pool.end();
}
