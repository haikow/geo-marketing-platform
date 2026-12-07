// 发布任务及回执（PRD 3.4.8 / 4.4；交互原型“发布任务及回执 · 列表”）：本人的任务、状态与原帖回执。
// 办理都在任务详情页进行，这里只列出来。

import { getCore, isDomainError, type PublishTaskSummary } from "@geo-platform/core";
import { SOURCE_TYPE_LABELS } from "@geo-platform/shared";
import Link from "next/link";
import { cellClassName, DataTable } from "@/components/app/data-table";
import { PageHeader } from "@/components/app/page-header";
import { Panel } from "@/components/app/panel";
import { taskPill } from "@/components/app/status-pill";
import { Button } from "@/components/ui/button";
import { formatStamp } from "@/lib/format";
import { taskHref } from "@/lib/links";
import { requirePageActor } from "@/lib/server/pages";

/** 列表里发布方式的写法，与交互原型一致。 */
const MODE_LABELS = { manual: "人工", api: "API" } as const;

export const metadata = { title: "发布任务及回执" };

export default async function TasksPage({ searchParams }: PageProps<"/tasks">) {
  const actor = await requirePageActor("/tasks");
  const params = await searchParams;
  const cursorValue = Number(typeof params.cursor === "string" ? params.cursor : "");
  const cursor = Number.isInteger(cursorValue) && cursorValue > 0 ? cursorValue : undefined;

  const result = await getCore()
    .publishing.listTasks(actor, { cursor, limit: 50 })
    .catch((error: unknown) => {
      // 没有发帖资格的员工读不了任务：页面照常打开，只给一句说明。
      if (isDomainError(error) && error.code === "FORBIDDEN") return null;
      throw error;
    });

  return (
    <div className="flex flex-col gap-5">
      <PageHeader title="发布任务及回执" description="单账号发布、对账与历史" />

      {result === null ? (
        <Panel>
          <p className="text-sm text-muted-foreground">你的账号没有发帖资格，不能查看或办理发布任务。</p>
        </Panel>
      ) : (
        <>
          <Panel>
            <DataTable
              head={["任务", "锁定稿件", "渠道 / 方式", "计划时间（上海）", "状态", "操作"]}
              // 标题列吃掉剩余宽度、超出省略；其余列按内容宽度排，按钮不会被挤到折行。
              columns={["content", "fill", "content", "content", "content", "content"]}
              empty={result.items.length === 0 ? "暂无发布任务" : undefined}
            >
              {result.items.map((task) => (
                <TaskRow key={task.id} task={task} />
              ))}
            </DataTable>
          </Panel>
          {result.nextCursor || cursor ? (
            <div className="flex items-center justify-between text-sm text-muted-foreground">
              <span>本页 {result.items.length} 条</span>
              <div className="flex gap-2">
                {cursor ? (
                  <Button variant="outline" size="sm" render={<Link href="/tasks" />} nativeButton={false}>
                    回到最新
                  </Button>
                ) : null}
                {result.nextCursor ? (
                  <Button
                    variant="outline"
                    size="sm"
                    render={<Link href={`/tasks?cursor=${result.nextCursor}`} />}
                    nativeButton={false}
                  >
                    更早的任务
                  </Button>
                ) : null}
              </div>
            </div>
          ) : null}
        </>
      )}
    </div>
  );
}

function TaskRow({ task }: { task: PublishTaskSummary }) {
  const postUrl = task.receipt?.postUrl;
  return (
    <tr>
      <td className={cellClassName("whitespace-nowrap")}>{task.code}</td>
      <td className={cellClassName()}>
        {/* 行上显示任务锁定的版本；稿件后来又改过也不会跟着变。 */}
        <div className="truncate text-foreground">{task.title || "（无标题）"}</div>
        <div className="mt-0.5 text-[11px] text-muted-foreground">
          v{task.versionNo} · {SOURCE_TYPE_LABELS[task.sourceType]}
        </div>
      </td>
      <td className={cellClassName("whitespace-nowrap")}>
        {task.account.displayName} / {MODE_LABELS[task.publishMode]}
      </td>
      <td className={cellClassName("whitespace-nowrap tabular-nums")}>
        <time dateTime={task.scheduledAt.toISOString()}>{formatStamp(task.scheduledAt)}</time>
      </td>
      <td className={cellClassName("whitespace-nowrap")}>{taskPill(task.status)}</td>
      <td className={cellClassName("whitespace-nowrap")}>
        <span className="flex items-center gap-3 whitespace-nowrap">
          <Button variant="outline" render={<Link href={taskHref(task.id)} />} nativeButton={false}>
            查看任务
          </Button>
          {postUrl && /^https?:\/\//.test(postUrl) ? (
            <a
              href={postUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="text-[#095DC2] hover:underline"
            >
              原帖 ↗
            </a>
          ) : null}
        </span>
      </td>
    </tr>
  );
}
