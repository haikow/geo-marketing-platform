// 后台队列：web 入队，worker 消费。队列定义只有这一份。
import { databaseConfig } from "@geo-platform/config";
import { GENERATION_JOB_NAME, type Queue } from "@geo-platform/core";
import { PgBoss } from "pg-boss";

/** pg-boss 自己的表放在独立的 schema 里，不与业务表混在一起。 */
export const PG_BOSS_SCHEMA = "pgboss";

export function createBoss(options: { max?: number; applicationName?: string } = {}): PgBoss {
  return new PgBoss({
    connectionString: databaseConfig().DATABASE_URL,
    schema: PG_BOSS_SCHEMA,
    max: options.max ?? 2,
    application_name: options.applicationName,
  });
}

/** 队列定义。web 和 worker 启动时都调用，重复调用是安全的。 */
export async function ensureGenerationQueue(boss: PgBoss): Promise<void> {
  const policy = {
    // 模型失败由 core 记成“失败”，等本人显式重试；
    // 这里的重试只针对进程被杀、数据库断连这类基础设施故障（重投是安全的，任务执行是幂等的）。
    retryLimit: 3,
    retryDelay: 10,
    // 单个任务的租约时长，超过后视为执行进程失联并重投。core 另会把超时的“生成中”任务记为失败。
    // 要大于模型超时允许的最大值（30 分钟）：本地大模型一次调用可能要好几分钟。
    expireInSeconds: 31 * 60,
    deleteAfterSeconds: 7 * 24 * 3600,
  };
  await boss.createQueue(GENERATION_JOB_NAME, policy);
  // createQueue 对已经存在的队列什么都不做，后来调过的策略要靠 updateQueue 才会落到库里的队列上。
  // 不更新的话，老库会一直停在最初建队列时的值：租约就曾是 600 秒，比模型超时还短。
  await boss.updateQueue(GENERATION_JOB_NAME, policy);
  // 回读一次。租约比模型超时短的话，还在正常执行的任务会被提前重投，所以这里直接报错而不是只记日志。
  const queue = await boss.getQueue(GENERATION_JOB_NAME);
  if (queue?.expireInSeconds !== policy.expireInSeconds) {
    throw new Error(
      `队列 ${GENERATION_JOB_NAME} 的租约没有生效：期望 ${policy.expireInSeconds} 秒，实际 ${queue?.expireInSeconds ?? "队列不存在"}`,
    );
  }
}

/** core 只认识这个很小的入队接口，不依赖具体队列产品。 */
export function bossQueue(boss: PgBoss): Queue {
  return {
    enqueue: async (jobName, payload) => {
      if (typeof payload !== "object" || payload === null) {
        throw new Error("入队的数据必须是对象");
      }
      await boss.send(jobName, payload);
    },
  };
}
