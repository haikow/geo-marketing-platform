export type { Db, Tx } from "./client.ts";
export { closeDb, getDb } from "./client.ts";
export * from "./schema/index.ts";

// 迁移不在主入口里：它要读取磁盘上的迁移目录，不能被打进应用包。
// 需要程序化迁移时从 "@geo-platform/db/migrations" 导入。
