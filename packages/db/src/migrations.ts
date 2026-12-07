// 程序化迁移：部署脚本与测试使用，与 drizzle-kit migrate 等价。
// 只在 Node 脚本里运行，不要在应用代码里导入：它要读取磁盘上的迁移目录。
import { fileURLToPath } from "node:url";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";

export const MIGRATIONS_FOLDER = fileURLToPath(new URL("../drizzle/", import.meta.url));

/** 把数据库迁移到最新版本。重复调用是安全的：已应用的迁移会跳过。 */
export async function migrateDatabase(db: NodePgDatabase<Record<string, unknown>>): Promise<void> {
  await migrate(db, { migrationsFolder: MIGRATIONS_FOLDER });
}
