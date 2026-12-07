import { databaseConfig } from "@geo-platform/config";
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { schema } from "./schema/index.ts";

export type Db = NodePgDatabase<typeof schema>;
/** 事务内的客户端，供需要在事务中组合多个写入的服务使用。 */
export type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

interface DbHandle {
  pool: Pool;
  db: Db;
}

declare global {
  // 开发模式热更新会反复加载模块，用全局变量保证只有一个连接池。
  var __geoPlatformDb: DbHandle | undefined;
}

/** 惰性创建并复用数据库客户端。首次调用时才读取 DATABASE_URL。 */
export function getDb(): Db {
  let handle = globalThis.__geoPlatformDb;
  if (!handle) {
    handle = createHandle(databaseConfig().DATABASE_URL);
    globalThis.__geoPlatformDb = handle;
  }
  return handle.db;
}

/** 关闭连接池。脚本和测试退出前调用，进程才会自然结束。 */
export async function closeDb(): Promise<void> {
  const handle = globalThis.__geoPlatformDb;
  if (!handle) return;
  globalThis.__geoPlatformDb = undefined;
  await handle.pool.end();
}

function createHandle(connectionString: string): DbHandle {
  const pool = new Pool({ connectionString, max: 10 });
  // 空闲连接出错时只记录日志，不让进程崩溃。
  pool.on("error", (error) => console.error("[db] idle client error", error));
  return { pool, db: drizzle(pool, { schema }) };
}
