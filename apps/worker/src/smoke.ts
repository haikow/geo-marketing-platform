// 冒烟检查：给指定员工发起一次“推荐选题”，等后台进程处理完并打印结果。
// 用来确认「数据库 → 队列 → worker → 模型」这条链路是通的，需要 worker 已在运行。
//   pnpm --filter @geo-platform/worker smoke -- --username ops_a
import { randomUUID } from "node:crypto";
import { attachQueue, getCore, sessionActor } from "@geo-platform/core";
import { closeDb } from "@geo-platform/db";
import { bossQueue, createBoss, ensureGenerationQueue } from "@geo-platform/jobs";

const args = process.argv.slice(2);

/** 支持 --username 值 与 --username=值 两种写法。 */
function flagValue(name: string): string | undefined {
  const index = args.indexOf(`--${name}`);
  if (index >= 0) return args[index + 1];
  const inline = args.find((arg) => arg.startsWith(`--${name}=`));
  return inline?.slice(name.length + 3);
}

const boss = createBoss({ applicationName: "geo-smoke" });
try {
  const username = flagValue("username");
  if (!username) throw new Error("用法：smoke -- --username 登录名");
  const core = getCore();
  const employee = await core.identity.findEmployeeByUsername(username);
  if (!employee) throw new Error(`员工不存在：${username}`);
  const actor = sessionActor(employee);

  await boss.start();
  await ensureGenerationQueue(boss);
  attachQueue(bossQueue(boss));

  const startedAt = Date.now();
  const job = await core.generation.requestTopics(actor, { requestId: randomUUID() });
  console.log(`已发起选题任务 ${job.code}，等待后台进程处理…`);

  const deadline = Date.now() + 180_000;
  let view = job;
  while (view.status === "queued" || view.status === "running") {
    if (Date.now() > deadline) throw new Error("等待超时：worker 没有处理这个任务，请确认 worker 已启动");
    await new Promise((resolve) => setTimeout(resolve, 2_000));
    view = await core.generation.getJob(actor, job.id);
  }

  console.log(
    JSON.stringify(
      {
        code: view.code,
        status: view.status,
        model: view.model,
        elapsedSeconds: Math.round((Date.now() - startedAt) / 1_000),
        error: view.error,
        candidates: view.candidates.map((candidate) => ({
          topic: candidate.topic,
          reason: candidate.reason,
        })),
      },
      null,
      2,
    ),
  );
  if (view.status !== "succeeded") process.exitCode = 1;
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
} finally {
  await boss.stop({ close: true, graceful: false });
  await closeDb();
}
