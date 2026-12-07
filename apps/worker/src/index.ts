// 后台进程：消费 AI 生成任务。与 web 分开部署，共用同一个 Postgres。
//   pnpm --filter @geo-platform/worker dev

import { GENERATION_JOB_NAME, getCore } from "@geo-platform/core";
import { closeDb } from "@geo-platform/db";
import { createBoss, ensureGenerationQueue } from "@geo-platform/jobs";

const SWEEP_INTERVAL_MS = 30_000;
const STALE_AFTER_MS = 60_000;

async function main(): Promise<void> {
  const core = getCore();
  const boss = createBoss({ max: 2, applicationName: "geo-worker" });
  boss.on("error", (error) => console.error("[队列]", error));

  await boss.start();
  await ensureGenerationQueue(boss);

  // 一次只执行一个任务：本地的模型吞吐有限，领多了只会互相等待。
  // 队列投递与兜底扫描共用这一条通道。
  let lane: Promise<void> = Promise.resolve();
  const runOneAtATime = (task: () => Promise<void>): Promise<void> => {
    const run = lane.then(task);
    lane = run.catch(() => {});
    return run;
  };

  await boss.work<GenerationJobPayload>(GENERATION_JOB_NAME, { batchSize: 1 }, async (jobs) => {
    for (const job of jobs) {
      const jobId = job.data?.jobId;
      if (typeof jobId !== "string") {
        console.error("[任务] 队列消息缺少 jobId，已跳过", job.id);
        continue;
      }
      console.log(`[任务] 开始执行 ${jobId}（第 ${job.retryCount + 1} 次投递）`);
      await runOneAtATime(async () => {
        try {
          // 模型失败、输出不合格都由 core 记成任务失败，这里不会抛出；抛出说明是基础设施故障，交给队列重投。
          await core.generation.runJob(jobId);
        } catch (error) {
          console.error(`[任务] ${jobId} 执行异常，将由队列重试`, error);
          throw error;
        }
      });
    }
  });

  // 兜底：任务建好但没入上队（队列短暂不可用，或 web 进程没接上队列）时，
  // 排队超过一分钟还没开始的任务由这里直接执行。
  const sweep = async () => {
    const ran = await core.generation.runStaleQueued(new Date(Date.now() - STALE_AFTER_MS));
    if (ran > 0) console.log(`[兜底] 执行了 ${ran} 个滞留在“待执行”的任务`);
  };
  const timer = setInterval(
    () => void runOneAtATime(sweep).catch((error) => console.error("[兜底] 扫描失败", error)),
    SWEEP_INTERVAL_MS,
  );
  timer.unref();

  console.log("worker 已启动，等待生成任务");

  let stopping = false;
  const shutdown = async (signal: string) => {
    if (stopping) return;
    stopping = true;
    clearInterval(timer);
    console.log(`收到 ${signal}，等待进行中的任务结束后退出`);
    await boss.stop({ close: true, graceful: true, timeout: 30_000 });
    await closeDb();
    process.exit(0);
  };
  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
}

interface GenerationJobPayload {
  jobId?: string;
}

main().catch((error) => {
  console.error("worker 启动失败", error);
  process.exit(1);
});
