// 发布任务及回执（PRD 3.4.8 / 3.5 / 4.4；交互原型 275-624）：本人的任务、状态与原帖回执。
// V4.11.6 支持独立自定义日期（允许未来计划排期）、任务状态、发布平台筛选与重置；本页不提供“新建内容”入口。

import { getCore, isDomainError, type PublishTaskSummary } from "@geo-platform/core";
import {
  APPROVAL_STATUS_LABELS,
  addDaysYmd,
  businessDayWindow,
  isValidYmd,
  PUBLISH_PLACEMENT_LABELS,
  SOURCE_TYPE_LABELS,
  type TaskStatus,
  taskStatuses,
} from "@geo-platform/shared";
import Link from "next/link";
import { cellClassName, DataTable } from "@/components/app/data-table";
import { PageHeader } from "@/components/app/page-header";
import { Panel } from "@/components/app/panel";
import { StatusPill, taskPill } from "@/components/app/status-pill";
import { TasksFilterBar } from "@/components/app/tasks-filter-bar";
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
  const core = getCore();
  const cursorValue = Number(typeof params.cursor === "string" ? params.cursor : "");
  const cursor = Number.isInteger(cursorValue) && cursorValue > 0 ? cursorValue : undefined;

  const rawStart =
    typeof params.startDate === "string" && isValidYmd(params.startDate) ? params.startDate : null;
  const rawEnd = typeof params.endDate === "string" && isValidYmd(params.endDate) ? params.endDate : null;
  const validRange = rawStart && rawEnd && rawStart <= rawEnd;
  const startDate = validRange ? rawStart : null;
  const endDate = validRange ? rawEnd : null;

  const status =
    typeof params.status === "string" && (taskStatuses as readonly string[]).includes(params.status)
      ? (params.status as TaskStatus)
      : null;
  const platform =
    typeof params.platform === "string" && params.platform.trim().length > 0
      ? params.platform.trim().toLowerCase()
      : null;

  const today = businessDayWindow(new Date()).day;
  const defaultEnd = addDaysYmd(today, 7);

  const [result, platforms] = await Promise.all([
    core.publishing
      .listTasks(actor, {
        cursor,
        limit: 50,
        ...(startDate ? { startDate } : {}),
        ...(endDate ? { endDate } : {}),
        ...(status ? { status } : {}),
        ...(platform ? { platform } : {}),
      })
      .catch((error: unknown) => {
        // 没有发帖资格的员工读不了任务：页面照常打开，只给一句说明。
        if (isDomainError(error) && error.code === "FORBIDDEN") return null;
        throw error;
      }),
    core.promotion.listPlatforms(true).catch(() => []),
  ]);

  const hasFilters = Boolean(startDate || endDate || status || platform);
  const paginationBase = new URLSearchParams();
  if (startDate) paginationBase.set("startDate", startDate);
  if (endDate) paginationBase.set("endDate", endDate);
  if (status) paginationBase.set("status", status);
  if (platform) paginationBase.set("platform", platform);
  const baseHref = paginationBase.toString() ? `/tasks?${paginationBase.toString()}` : "/tasks";
  const nextHref = result?.nextCursor
    ? `${baseHref}${paginationBase.toString() ? "&" : "?"}cursor=${result.nextCursor}`
    : "/tasks";

  return (
    <div className="flex flex-col gap-5">
      <PageHeader title="发布任务及回执" description="单账号发布排期、人工办理、对账与真实原帖回执" />

      {result === null ? (
        <Panel>
          <p className="text-sm text-muted-foreground">你的账号没有发帖资格，不能查看或办理发布任务。</p>
        </Panel>
      ) : (
        <>
          <Panel>
            <div className="flex flex-col gap-4">
              <TasksFilterBar
                today={today}
                defaultEnd={defaultEnd}
                startDate={startDate}
                endDate={endDate}
                status={status}
                platform={platform}
                platforms={platforms}
                totalCount={result.items.length}
              />

              <DataTable
                head={["任务", "锁定稿件 / 推广", "渠道 / 方式", "发布时间（上海）", "状态", "操作"]}
                columns={["content", "fill", "content", "content", "content", "content"]}
                empty={
                  result.items.length === 0
                    ? hasFilters
                      ? "当前筛选下暂无发布任务"
                      : "暂无发布任务"
                    : undefined
                }
              >
                {result.items.map((task) => (
                  <TaskRow key={task.id} task={task} />
                ))}
              </DataTable>
            </div>
          </Panel>
          {result.nextCursor || cursor ? (
            <div className="flex items-center justify-between text-sm text-muted-foreground">
              <span>本页 {result.items.length} 条</span>
              <div className="flex gap-2">
                {cursor ? (
                  <Button variant="outline" size="sm" render={<Link href={baseHref} />} nativeButton={false}>
                    回到最新
                  </Button>
                ) : null}
                {result.nextCursor ? (
                  <Button variant="outline" size="sm" render={<Link href={nextHref} />} nativeButton={false}>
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
  const displayTime = task.status === "succeeded" && task.receipt ? task.receipt.actualAt : task.scheduledAt;
  const timeKindLabel = task.status === "succeeded" && task.receipt ? "实际发布时间" : "计划发布时间";

  return (
    <tr>
      <td className={cellClassName("whitespace-nowrap")}>{task.code}</td>
      <td className={cellClassName()}>
        <div className="truncate text-foreground">{task.title || "（无标题）"}</div>
        <div className="mt-0.5 text-[11px] text-muted-foreground">
          {task.contentCode} / v{task.versionNo} · {SOURCE_TYPE_LABELS[task.sourceType]}
          {task.promotion
            ? ` · ${task.promotion.promotionCode ?? task.promotion.trackingId}${
                task.promotion.configVersion ? ` (配置 v${task.promotion.configVersion})` : ""
              }`
            : ""}
        </div>
      </td>
      <td className={cellClassName("whitespace-nowrap text-xs")}>
        <div className="font-medium text-foreground">{task.account.displayName}</div>
        <div className="text-[11px] text-muted-foreground">
          {PUBLISH_PLACEMENT_LABELS[task.placement]} · {MODE_LABELS[task.publishMode]}
        </div>
      </td>
      <td className={cellClassName("whitespace-nowrap tabular-nums")}>
        <time dateTime={displayTime.toISOString()}>{formatStamp(displayTime)}</time>
        <div className="text-[11px] text-muted-foreground">{timeKindLabel}</div>
      </td>
      <td className={cellClassName("whitespace-nowrap")}>
        <span className="inline-flex flex-wrap items-center gap-1.5">
          {taskPill(task.status)}
          {task.approvalStatus !== "approved" ? (
            <StatusPill tone={task.approvalStatus === "rejected" ? "danger" : "info"}>
              {APPROVAL_STATUS_LABELS[task.approvalStatus]}
            </StatusPill>
          ) : null}
        </span>
      </td>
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
          ) : task.receipt?.postId ? (
            <span className="text-xs text-muted-foreground" title={`证据键：${task.receipt.postId}`}>
              Story 归档回执
            </span>
          ) : null}
        </span>
      </td>
    </tr>
  );
}
