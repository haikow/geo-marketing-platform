// 入队端：第一次入队时才连接队列。只在 Node 运行时加载，见 src/instrumentation.ts。
import { attachQueue, type Queue } from "@geo-platform/core";
import { bossQueue, createBoss, ensureGenerationQueue } from "@geo-platform/jobs";

type Boss = ReturnType<typeof createBoss>;

declare global {
  // 开发模式热更新会重复加载模块，用全局变量保证只连一次队列。
  var __geoPlatformBoss: { started: Promise<Boss> | null } | undefined;
}

/** 构建阶段和不用 AI 的页面都不需要队列可用；连接失败后，下次入队会重试。 */
async function startedBoss(): Promise<Boss> {
  let handle = globalThis.__geoPlatformBoss;
  if (!handle) {
    handle = { started: null };
    globalThis.__geoPlatformBoss = handle;
  }
  if (!handle.started) {
    handle.started = (async () => {
      const boss = createBoss({ max: 2, applicationName: "geo-web" });
      boss.on("error", (error) => console.error("[队列]", error));
      await boss.start();
      await ensureGenerationQueue(boss);
      return boss;
    })().catch((error: unknown) => {
      handle.started = null;
      throw error;
    });
  }
  return handle.started;
}

const lazyQueue: Queue = {
  enqueue: async (jobName, payload) => {
    await bossQueue(await startedBoss()).enqueue(jobName, payload);
  },
};

export function attachLazyQueue(): void {
  attachQueue(lazyQueue);
}
