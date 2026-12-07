"use client";

// 发布任务详情（PRD 3.4.8 / 3.5.3 / 3.5.4 / 4.4；交互原型 04）。
// 按任务状态给出办理入口：开始办理、改期 / 切换方式、取消、复制锁定正文、查看素材、登记对账、更正回执。
// 每个按钮能不能点由任务当前状态决定，最终以服务端的状态机为准：不符合规则的动作会被拒绝并把原因显示出来。

import type { ChannelAccountView, OperateTaskResult, PublishTaskView } from "@geo-platform/core";
import {
  CHANNEL_PLATFORMS,
  type PromotionEntryType,
  SOURCE_TYPE_LABELS,
  TASK_EVENT_LABELS,
  TASK_STATUS_LABELS,
  type TaskEvent,
  type TaskStatus,
} from "@geo-platform/shared";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { type ReactNode, useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { AppDialog } from "@/components/app/app-dialog";
import { cellClassName, DataTable } from "@/components/app/data-table";
import { Notice } from "@/components/app/notice";
import { PageHeader } from "@/components/app/page-header";
import { Panel } from "@/components/app/panel";
import { StatusPill, taskPill } from "@/components/app/status-pill";
import { CorrectReceiptDialog, ReconcileDialog } from "@/components/app/task-receipt-dialogs";
import { RescheduleDialog } from "@/components/app/task-reschedule-dialog";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { api, errorMessage, type Jsonified } from "@/lib/api-client";
import { formatDate, formatStamp } from "@/lib/format";
import { promotionHref, taskHref } from "@/lib/links";
import { toDateTimeLocal } from "@/lib/schedule-time";
import { takeTaskHint } from "@/lib/task-hint";

/** 列表和详情里发布方式的写法，与交互原型一致。 */
const MODE_LABELS = { manual: "人工", api: "API" } as const;

type DialogKind =
  | "start"
  | "cancel"
  | "reschedule"
  | "reconcile"
  | "correct"
  | "copied"
  | "assets"
  | "repeat"
  | null;

interface TaskDetailProps {
  task: PublishTaskView;
  /** 发布账号；没配置时为空，影响改期时能不能选自动发帖 */
  account: ChannelAccountView | null;
  /** 任务确认时锁定的 App 推广入口；按普通内容发布的任务为空 */
  promotion: { entryType: PromotionEntryType; entryCode: string } | null;
}

export function TaskDetail({ task, account, promotion }: TaskDetailProps) {
  const router = useRouter();
  const [dialog, setDialog] = useState<DialogKind>(null);
  const [pending, setPending] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [cancelReason, setCancelReason] = useState("");

  useEffect(() => {
    // 从编辑器转过来时带着的“操作提示”：只认指向当前任务的，显示一次。
    const hint = takeTaskHint();
    if (hint?.taskId === task.id) setDialog("repeat");
  }, [task.id]);

  function open(kind: DialogKind) {
    setActionError(null);
    setDialog(kind);
  }

  function close() {
    setDialog(null);
    setActionError(null);
    setCancelReason("");
  }

  /** 回执保存成功或弹窗被关掉：重新读取任务，状态、回执和历史跟着更新。 */
  function done() {
    close();
    router.refresh();
  }

  /** 办理一个动作。成功后重新读取任务；失败的原因显示在弹窗里，没有弹窗时用通知。 */
  async function run(body: Record<string, unknown>): Promise<boolean> {
    if (pending) return false;
    setPending(true);
    setActionError(null);
    setNotice(null);
    try {
      const result = await api<Jsonified<OperateTaskResult>>(`/api/v1/tasks/${task.id}/actions`, {
        method: "POST",
        body: JSON.stringify(body),
      });
      if (result.notice) setNotice(result.notice);
      setDialog(null);
      router.refresh();
      return true;
    } catch (error) {
      if (dialog) setActionError(errorMessage(error));
      else toast.error(errorMessage(error));
      return false;
    } finally {
      setPending(false);
    }
  }

  async function copyBody() {
    // 正文和话题标签一起复制，发帖时直接粘贴。
    const text = [task.version.body, task.version.hashtags.join(" ")].filter(Boolean).join("\n\n");
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      // 浏览器不让用剪贴板接口时退回老办法。
      const helper = document.createElement("textarea");
      helper.value = text;
      document.body.append(helper);
      helper.select();
      document.execCommand("copy");
      helper.remove();
    }
    open("copied");
  }

  const scheduled = new Date(task.scheduledAt);
  const scheduleLabel =
    task.localDate && task.localTime
      ? `${task.localDate} ${task.localTime}`
      : toDateTimeLocal(scheduled, task.timezone);

  const statusNote = (() => {
    if (task.status === "paused" && task.pauseReason) return task.pauseReason;
    if (task.status === "failed" && task.failureReason) return task.failureReason;
    if (task.status === "superseded" && task.replaced.supersededByCode) {
      return `此任务已由 ${task.replaced.supersededByCode} 替代，不再执行。`;
    }
    if (task.status === "executing") return "自动发帖执行中，结果出来后会自动更新。";
    return null;
  })();

  /** 操作按钮按行分组：主要操作一行，次要操作一行，和交互原型的排法一致。 */
  const actionRows: Array<{ key: string; node: ReactNode }> = [];
  const secondary = (node: ReactNode) => actionRows.push({ key: "secondary", node });
  switch (task.status) {
    case "pending":
      actionRows.push({
        key: "primary",
        node: (
          <Button variant="outline" disabled={pending} onClick={() => run({ action: "check_due" })}>
            检查是否到期
          </Button>
        ),
      });
      secondary(
        <>
          <Button variant="outline" onClick={() => open("reschedule")}>
            改期 / 切换方式
          </Button>
          <Button variant="outline" onClick={() => open("cancel")}>
            取消任务
          </Button>
        </>,
      );
      break;
    case "pending_manual":
      actionRows.push({
        key: "primary",
        node: (
          <Button onClick={() => open("start")} disabled={pending}>
            开始办理
          </Button>
        ),
      });
      secondary(
        <>
          <Button variant="outline" onClick={() => open("reschedule")}>
            改期 / 切换方式
          </Button>
          <Button variant="outline" onClick={() => open("cancel")}>
            取消任务
          </Button>
        </>,
      );
      break;
    case "reconciling": {
      // 人工发帖要从平台自己的后台发；自动发帖结果未知时没有“原生入口”这一步。
      const composeUrl =
        task.publishMode === "manual" ? CHANNEL_PLATFORMS[task.account.platform]?.composeUrl : undefined;
      actionRows.push({
        key: "primary",
        node: (
          <>
            <Button variant="outline" onClick={copyBody}>
              复制锁定正文
            </Button>
            <Button variant="outline" onClick={() => open("assets")}>
              查看素材
            </Button>
            {composeUrl ? (
              <a
                href={composeUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="text-[#095DC2] hover:underline"
              >
                打开平台原生入口 ↗
              </a>
            ) : null}
            <Button onClick={() => open("reconcile")}>登记对账结果</Button>
          </>
        ),
      });
      break;
    }
    case "paused":
      actionRows.push({
        key: "primary",
        node: (
          <Button variant="outline" disabled={pending} onClick={() => run({ action: "resume" })}>
            恢复任务
          </Button>
        ),
      });
      secondary(
        <Button variant="outline" onClick={() => open("cancel")}>
          取消任务
        </Button>,
      );
      break;
    case "succeeded":
      actionRows.push({
        key: "primary",
        node: (
          <Button variant="outline" onClick={() => open("correct")}>
            更正回执
          </Button>
        ),
      });
      break;
    default:
      break;
  }

  const history = useMemo(() => historyRows(task.events, task.receipts), [task.events, task.receipts]);
  const confirmation = task.version.confirmation;
  const postUrl = task.receipt?.postUrl;

  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        title="发布任务详情"
        description={`${task.code} · ${task.account.displayName} · ${MODE_LABELS[task.publishMode]} · ${SOURCE_TYPE_LABELS[task.sourceType]}稿`}
      >
        {promotion ? (
          <Button render={<Link href={promotionHref(task.id)} />} nativeButton={false}>
            查看推广漏斗
          </Button>
        ) : null}
        <Button variant="outline" render={<Link href="/tasks" />} nativeButton={false}>
          返回任务列表
        </Button>
      </PageHeader>

      <Panel title="任务状态">
        <div className="flex flex-col gap-4">
          <div className="flex flex-wrap items-center gap-2 text-sm">
            {taskPill(task.status)}
            <span>
              · {scheduleLabel} {task.timezone} · UTC {scheduled.toISOString()}
            </span>
          </div>
          {statusNote ? (
            <Notice tone={task.status === "superseded" ? "info" : "warning"}>{statusNote}</Notice>
          ) : null}
          {notice ? <Notice>{notice}</Notice> : null}
          {actionRows.length > 0 ? (
            <div className="flex flex-col gap-3">
              {actionRows.map((row) => (
                <div key={row.key} className="flex flex-wrap items-center gap-3">
                  {row.node}
                </div>
              ))}
            </div>
          ) : null}
        </div>
      </Panel>

      <Panel title="锁定稿件">
        <div className="flex flex-col gap-3">
          <p className="text-sm">
            {task.contentCode} · v{task.version.versionNo}
          </p>
          {task.version.title ? <p className="text-base font-bold">{task.version.title}</p> : null}
          <p className="whitespace-pre-wrap">{task.version.body}</p>
          {task.version.hashtags.length > 0 ? (
            <p className="text-muted-foreground">{task.version.hashtags.join(" ")}</p>
          ) : null}
          {task.version.assets.length > 0 ? (
            <ul className="flex flex-wrap gap-3">
              {task.version.assets.map((asset) => (
                <li key={asset.id} className="w-36">
                  {/* biome-ignore lint/performance/noImgElement: 素材图来自本站，尺寸不固定 */}
                  <img
                    src={asset.url}
                    alt={asset.licenseSource}
                    className="h-24 w-36 rounded-md border object-cover"
                  />
                </li>
              ))}
            </ul>
          ) : null}
          <p className="text-sm text-muted-foreground">
            核对依据{" "}
            {confirmation ? `固定核验清单通过${confirmation.note ? ` · ${confirmation.note}` : ""}` : "—"}
          </p>
        </div>
      </Panel>

      {task.status === "succeeded" && task.receipt ? (
        <Panel title="当前回执">
          <div className="flex flex-col gap-3">
            <div className="flex flex-wrap items-center gap-2 text-sm">
              <StatusPill tone="info">有效成功</StatusPill>
              <span>
                · {formatStamp(task.receipt.actualAt)} · {task.account.handle}
              </span>
            </div>
            {postUrl && /^https?:\/\//.test(postUrl) ? (
              <div>
                <a
                  href={postUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-[#095DC2] hover:underline"
                >
                  查看原帖 ↗
                </a>
              </div>
            ) : null}
          </div>
        </Panel>
      ) : null}

      <Panel title="操作与回执历史">
        {/* 说明列吃掉剩余宽度；时间与变化两列按内容宽度排，和原型一样紧挨着。 */}
        <DataTable
          head={["时间（上海）", "变化", "说明"]}
          columns={["content", "content", "fill"]}
          empty={history.length === 0 ? "暂无记录" : undefined}
        >
          {history.map((row) => (
            <tr key={`${row.at}:${row.change}:${row.note}`}>
              <td className={cellClassName("whitespace-nowrap tabular-nums")}>{formatStamp(row.at)}</td>
              <td className={cellClassName("whitespace-nowrap")}>{row.change}</td>
              <td className={cellClassName("whitespace-pre-wrap break-words")}>{row.note}</td>
            </tr>
          ))}
        </DataTable>
      </Panel>

      {/* ---- 弹窗 ---- */}
      <AppDialog
        open={dialog === "start"}
        onOpenChange={(next) => {
          if (!next && !pending) close();
        }}
        title={<span className="text-[22px]">开始人工发帖</span>}
        description={`${task.code} · ${task.account.displayName} · 锁定稿件 v${task.version.versionNo}`}
        footer={
          <>
            <Button variant="outline" onClick={close} disabled={pending}>
              返回任务
            </Button>
            <Button onClick={() => run({ action: "start" })} disabled={pending}>
              确认开始
            </Button>
          </>
        }
      >
        <p>开始后任务进入待核对。请在获准账号后台发帖并登记真实回执。</p>
        <p className="text-muted-foreground">关闭页面后可以从原任务续办。结果未知时先查原生平台记录。</p>
      </AppDialog>

      <AppDialog
        open={dialog === "cancel"}
        onOpenChange={(next) => {
          if (!next && !pending) close();
        }}
        size="sm"
        title="取消发布任务"
        footerLeft={
          <Button variant="outline" onClick={close} disabled={pending}>
            取消
          </Button>
        }
        footer={
          <Button onClick={() => run({ action: "cancel", reason: cancelReason.trim() })} disabled={pending}>
            确认取消
          </Button>
        }
      >
        <Notice tone="warning">取消后此任务无法再执行，原确认和历史仍可回查。</Notice>
        <div className="flex flex-col gap-1">
          <Label htmlFor="cancel-reason">取消原因</Label>
          <Textarea
            id="cancel-reason"
            rows={2}
            maxLength={200}
            value={cancelReason}
            onChange={(event) => setCancelReason(event.target.value)}
          />
        </div>
        {actionError ? (
          <p role="alert" className="text-[#A42C25]">
            {actionError}
          </p>
        ) : null}
      </AppDialog>

      <AppDialog
        open={dialog === "copied"}
        onOpenChange={(next) => {
          if (!next) close();
        }}
        title="已复制"
        footerLeft={
          <Button variant="outline" onClick={close}>
            取消
          </Button>
        }
      >
        <p>锁定正文已复制。</p>
      </AppDialog>

      <AppDialog
        open={dialog === "assets"}
        onOpenChange={(next) => {
          if (!next) close();
        }}
        title="锁定授权图"
        footerLeft={
          <Button variant="outline" onClick={close}>
            取消
          </Button>
        }
      >
        <ul className="flex flex-col gap-3">
          {task.version.assets.map((asset) => (
            <li key={asset.id} className="flex flex-col gap-1">
              {/* biome-ignore lint/performance/noImgElement: 素材图来自本站，尺寸不固定 */}
              <img
                src={asset.url}
                alt={asset.licenseSource}
                className="h-24 w-40 rounded-md border object-cover"
              />
              <span>
                {asset.licenseSource} ·{" "}
                {asset.licenseType === "long_term"
                  ? "长期授权"
                  : `许可至 ${formatDate(asset.licenseValidUntil)}`}
              </span>
            </li>
          ))}
        </ul>
      </AppDialog>

      <AppDialog
        open={dialog === "repeat"}
        onOpenChange={(next) => {
          if (!next) close();
        }}
        title="操作提示"
        footerLeft={
          <Button variant="outline" onClick={close}>
            取消
          </Button>
        }
      >
        <p className="text-[#8E302A]">此版本和账号已有任务，请回查原任务或安排新版本。</p>
      </AppDialog>

      {dialog === "reconcile" ? <ReconcileDialog task={task} onDone={done} /> : null}
      {dialog === "correct" && task.receipt ? <CorrectReceiptDialog task={task} onDone={done} /> : null}
      {dialog === "reschedule" ? (
        <RescheduleDialog
          task={task}
          account={account}
          onDone={close}
          onRescheduled={(newTaskId) => {
            close();
            // 新计划是一份新任务：直接转到它的详情页。
            router.push(taskHref(newTaskId));
          }}
        />
      ) : null}
    </div>
  );
}

/** 流水里每一种变化的说明；有原因时把原因接在后面。 */
const EVENT_NOTES: Record<string, string> = {
  dispatch: "建立任务",
  supersede: "已被新计划替代",
  reconcile_not_published: "已确认未发",
  cancel: "已取消",
};

function describeEvent(event: string, reason: string): string {
  const label = EVENT_NOTES[event] ?? TASK_EVENT_LABELS[event as TaskEvent] ?? event;
  // 建立任务和被替代这两类，原因本身就是完整的说明。
  if (event === "dispatch" || event === "supersede") return reason || label;
  return reason ? `${label}：${reason}` : label;
}

interface HistoryRow {
  at: string;
  change: string;
  note: string;
}

/**
 * 状态流水加上回执更正记录，按发生顺序排列。
 * 建立任务那一步不算“操作”：刚建好的任务历史为空（交互原型 MVP.task 显示“暂无记录”）；
 * 改期后新任务的建立带着“替代原任务”的原因，这一条要留。
 */
function historyRows(events: PublishTaskView["events"], receipts: PublishTaskView["receipts"]): HistoryRow[] {
  const statusName = (status: TaskStatus | null) => (status ? TASK_STATUS_LABELS[status] : "—");
  const rows: HistoryRow[] = events
    .filter((event) => event.event !== "dispatch" || event.reason !== "")
    .map((event) => ({
      at: event.createdAt.toISOString(),
      change: `${event.fromStatus ? statusName(event.fromStatus) : "新建"} → ${statusName(event.toStatus)}`,
      note: describeEvent(event.event, event.reason),
    }));
  for (const receipt of receipts) {
    // 被更正过的回执：在新回执建立的时刻记一行，原值和新值都留痕（PRD 4.4“更正回执”）。
    if (!receipt.previous) continue;
    rows.push({
      at: receipt.createdAt.toISOString(),
      change: "成功 → 成功",
      note: `更正回执：原帖 ${receipt.previous.postUrl}（${formatStamp(receipt.previous.actualAt)}）改为 ${receipt.postUrl}（${formatStamp(receipt.actualAt)}）；原因：${receipt.reason}`,
    });
  }
  return rows.sort((a, b) => a.at.localeCompare(b.at));
}
