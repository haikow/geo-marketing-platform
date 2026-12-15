"use client";

// 发布任务详情（PRD 3.4.8 / 3.5.3 / 3.5.4 / 4.4；交互原型 04）。
// 按任务状态给出办理入口：开始办理、改期 / 切换方式、取消、复制锁定正文、查看素材、登记对账、更正回执。
// 每个按钮能不能点由任务当前状态决定，最终以服务端的状态机为准：不符合规则的动作会被拒绝并把原因显示出来。

import type {
  ChannelAccountView,
  OperateTaskResult,
  PhonePublishTaskResult,
  PublishTaskView,
} from "@geo-platform/core";
import {
  APPROVAL_STATUS_LABELS,
  CHANNEL_PLATFORMS,
  IOS_FALLBACK_MODE_LABELS,
  isVideoMimeType,
  type PhonePublishMode,
  PROMOTION_ENTRY_LABELS,
  PROMOTION_MODE_LABELS,
  type PromotionEntryType,
  PUBLISH_PLACEMENT_LABELS,
  SOURCE_TYPE_LABELS,
  TASK_EVENT_LABELS,
  TASK_STATUS_LABELS,
  type TaskEvent,
  type TaskStatus,
  TRAFFIC_TYPE_LABELS,
} from "@geo-platform/shared";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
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
import { useRequestKey } from "@/lib/request-key";
import { toDateTimeLocal } from "@/lib/schedule-time";
import { takeTaskHint } from "@/lib/task-hint";

/** 列表和详情里发布方式的写法，与交互原型一致。 */
const MODE_LABELS = { manual: "人工", api: "API" } as const;

type DialogKind =
  | "start"
  | "cancel"
  | "approve"
  | "reject_approval"
  | "phone_publish"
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
  const requestKey = useRequestKey();
  const phoneEpochRef = useRef(0);
  const [dialog, setDialog] = useState<DialogKind>(null);
  const [pending, setPending] = useState(false);
  const [phonePendingMode, setPhonePendingMode] = useState<PhonePublishMode | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [cancelReason, setCancelReason] = useState("");
  const [approvalNote, setApprovalNote] = useState("已核验目标账号、文案、素材许可与专属推广短链");

  const isStory = task.placement === "story" || task.storySemiAuto;
  const canPhonePublish =
    !isStory &&
    task.approvalStatus === "approved" &&
    (task.status === "pending_manual" || task.status === "pending" || task.status === "reconciling") &&
    ["instagram", "x", "youtube"].includes(task.account.platform.toLowerCase());
  const needsApproval =
    task.approvalStatus !== "approved" && !["succeeded", "cancelled", "superseded"].includes(task.status);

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

  async function runPhonePublish(mode: PhonePublishMode) {
    if (pending) return;
    setPending(true);
    setPhonePendingMode(mode);
    setActionError(null);
    setNotice(null);
    try {
      const requestId = requestKey({ taskId: task.id, mode, epoch: phoneEpochRef.current });
      const result = await api<Jsonified<PhonePublishTaskResult>>(`/api/v1/tasks/${task.id}/phone-publish`, {
        method: "POST",
        body: JSON.stringify({ requestId, mode }),
      });
      phoneEpochRef.current += 1;
      if (result.notice) setNotice(result.notice);
      toast.success(
        result.status === "succeeded"
          ? "真机已完成发布并自动回填原帖回执"
          : mode === "dry_run_stay"
            ? "已推送到手机发布确认页，请在手机上查看"
            : "手机端已触发发布，请核对回执状态",
      );
      setDialog(null);
      router.refresh();
    } catch (error) {
      if (dialog) setActionError(errorMessage(error));
      else toast.error(errorMessage(error));
    } finally {
      setPending(false);
      setPhonePendingMode(null);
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

  async function copyDerivedLink() {
    const link = task.promotion?.derivedUrl;
    if (!link) return;
    try {
      await navigator.clipboard.writeText(link);
    } catch {
      const helper = document.createElement("textarea");
      helper.value = link;
      document.body.append(helper);
      helper.select();
      document.execCommand("copy");
      helper.remove();
    }
    toast.success("已复制本平台专属推广链接（含 ?src= 与 ?pub= 锁定尾缀）");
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
      if (task.approvalStatus === "approved") {
        actionRows.push({
          key: "primary",
          node: (
            <Button variant="outline" disabled={pending} onClick={() => run({ action: "resume" })}>
              恢复任务
            </Button>
          ),
        });
      }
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
        description={`${task.code} · ${task.account.displayName} · ${PUBLISH_PLACEMENT_LABELS[task.placement]} · ${TRAFFIC_TYPE_LABELS[task.trafficType]} · ${MODE_LABELS[task.publishMode]} · ${SOURCE_TYPE_LABELS[task.sourceType]}稿`}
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
            <StatusPill
              tone={
                task.approvalStatus === "approved"
                  ? "success"
                  : task.approvalStatus === "rejected"
                    ? "danger"
                    : "info"
              }
            >
              {APPROVAL_STATUS_LABELS[task.approvalStatus]}
            </StatusPill>
            <span>
              · {PUBLISH_PLACEMENT_LABELS[task.placement]} · {scheduleLabel} {task.timezone} · UTC{" "}
              {scheduled.toISOString()}
            </span>
          </div>
          {statusNote ? (
            <Notice tone={task.status === "superseded" ? "info" : "warning"}>{statusNote}</Notice>
          ) : null}
          {needsApproval ? (
            <div className="flex flex-col gap-2.5 rounded-lg border border-[#CBE0FA] bg-[#EFF6FF] p-4 text-sm">
              <div>
                <p className="font-bold text-[#1D406B]">
                  目标级人工审批：{APPROVAL_STATUS_LABELS[task.approvalStatus]}
                </p>
                <p className="mt-0.5 text-xs text-[#3F5975]">
                  {task.approvalNote
                    ? `上次审批意见：${task.approvalNote}`
                    : "核对本目标平台版位、锁定文案、素材授权与专属推广链接无误后，审批通过即可进入发布办理。"}
                </p>
              </div>
              <div className="flex flex-wrap gap-2.5">
                <Button
                  size="sm"
                  disabled={pending}
                  onClick={() => {
                    setApprovalNote("已核验目标账号、版位、素材许可与专属推广短链");
                    open("approve");
                  }}
                >
                  审批通过并放行
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={pending}
                  onClick={() => {
                    setApprovalNote("");
                    open("reject_approval");
                  }}
                >
                  审批退回
                </Button>
              </div>
            </div>
          ) : null}
          {isStory ? (
            <div className="rounded-lg border border-[#DCE6F5] bg-[#F7FAFF] p-3.5 text-xs leading-relaxed text-[#17233D]">
              <p className="font-bold">Instagram Story 贴纸半自动发布指引</p>
              <p className="mt-1 text-muted-foreground">
                ① 下载下方锁定图片或成片视频并在 Instagram App 新建 Story → ② 添加「链接贴纸（Link
                Sticker）」并粘贴下方锁定的专属短链（自动携带 ?src=instagram&amp;pub={task.code}）→ ③
                发布后在「登记对账结果」填写 Story 链接；若已过 24 小时归档，可留空链接并填写 Story ID
                与归档核验说明。
              </p>
            </div>
          ) : null}
          {canPhonePublish ? (
            <div className="flex flex-col gap-2.5 rounded-lg border border-[#C9DCF6] bg-[#F3F8FF] p-3.5 text-xs">
              <div>
                <p className="text-sm font-bold text-[#14396B]">instaHub 手机推送发帖（USB 已连接手机）</p>
                <p className="mt-0.5 leading-relaxed text-[#385479]">
                  自动将下方锁定的授权
                  {task.version.assets.some((a) => a.kind === "video") ? "短视频" : "图片"}
                  、英文正文、话题标签
                  {task.promotion?.derivedUrl ? "与本平台专属 ?src= 推广短链" : ""}
                  推送到手机端 {CHANNEL_PLATFORMS[task.account.platform]?.label ?? task.account.platform}{" "}
                  应用（直发受间隔 ≥30 分钟、24 小时 ≤3 条防封号保护）。
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2.5">
                <Button
                  size="sm"
                  variant="outline"
                  disabled={pending}
                  onClick={() => void runPhonePublish("dry_run_stay")}
                >
                  {phonePendingMode === "dry_run_stay"
                    ? "正在推送到手机确认页…"
                    : "📱 推到手机停在确认页（人工点发）"}
                </Button>
                <Button size="sm" disabled={pending} onClick={() => open("phone_publish")}>
                  {phonePendingMode === "publish" ? "手机正在自动发帖…" : "🚀 一键真机直发并回填回执"}
                </Button>
              </div>
              {phonePendingMode ? (
                <p className="text-[#165BD5]">
                  正在通过 USB 唤醒手机、传输锁定素材并填写文案（约 20~45
                  秒，请保持手机亮屏解锁，勿触碰屏幕）…
                </p>
              ) : null}
            </div>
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

      {task.promotion ? (
        <Panel
          title="锁定推广配置与本平台专属链接"
          description="确认发布那一刻锁定的主链接配置版本与本平台派生地址；后续主链接升版本不影响本次任务回执。"
        >
          <div className="flex flex-col gap-3 text-sm">
            <p>
              主链接：{task.promotion.promotionCode ?? task.promotion.trackingId}（追踪编号{" "}
              {task.promotion.trackingId}
              {task.promotion.configVersion ? ` · 配置 v${task.promotion.configVersion}` : ""}）　｜　入口：
              {PROMOTION_ENTRY_LABELS[task.promotion.entryType]}　｜　方式：
              {PROMOTION_MODE_LABELS[task.promotion.mode]}　｜　iOS 策略：
              {IOS_FALLBACK_MODE_LABELS[task.promotion.iosFallbackMode]}
            </p>
            {task.promotion.derivedUrl ? (
              <code className="block rounded-md bg-[#F2F7FF] px-3 py-2 font-mono text-xs break-all text-[#0F3D7A]">
                {task.promotion.derivedUrl}
              </code>
            ) : null}
            <div className="flex flex-wrap gap-2.5">
              {task.promotion.derivedUrl ? (
                <Button size="sm" variant="outline" onClick={() => void copyDerivedLink()}>
                  复制本平台专属推广链接
                </Button>
              ) : null}
              <Button
                size="sm"
                variant="outline"
                render={<Link href={promotionHref(task.id)} />}
                nativeButton={false}
              >
                查看推广链路与效果
              </Button>
              <a
                href="/api/v1/promotion/mappings?format=csv"
                className="inline-flex h-8 items-center rounded-md border border-input bg-background px-3 text-xs font-medium hover:bg-accent"
              >
                导出映射对照 CSV
              </a>
            </div>
          </div>
        </Panel>
      ) : null}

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
              {task.version.assets.map((asset) =>
                asset.kind === "video" || isVideoMimeType(asset.mimeType) ? (
                  <li key={asset.id} className="w-48">
                    {/* biome-ignore lint/a11y/useMediaCaption: 锁定视频预览 */}
                    <video
                      src={asset.url}
                      controls
                      preload="metadata"
                      className="h-28 w-48 rounded-md border bg-black object-cover"
                    />
                  </li>
                ) : (
                  <li key={asset.id} className="w-36">
                    {/* biome-ignore lint/performance/noImgElement: 素材图来自本站，尺寸不固定 */}
                    <img
                      src={asset.url}
                      alt={asset.licenseSource}
                      className="h-24 w-36 rounded-md border object-cover"
                    />
                  </li>
                ),
              )}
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
              <div className="flex flex-wrap items-center gap-3 text-sm">
                <a
                  href={postUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-[#095DC2] hover:underline"
                >
                  查看原帖 ↗
                </a>
                {task.receipt.postId ? (
                  <span className="text-xs text-muted-foreground">帖子 ID：{task.receipt.postId}</span>
                ) : null}
              </div>
            ) : task.receipt.postId ? (
              <p className="text-sm text-[#1D406B]">
                Story 24 小时到期归档证据键：<code className="font-mono">{task.receipt.postId}</code>
              </p>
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
        open={dialog === "approve" || dialog === "reject_approval"}
        onOpenChange={(next) => {
          if (!next && !pending) close();
        }}
        size="sm"
        title={dialog === "approve" ? "审批通过并放行目标任务" : "退回目标发布审批"}
        description={`${task.code} · ${task.account.displayName} · ${PUBLISH_PLACEMENT_LABELS[task.placement]}`}
        footerLeft={
          <Button variant="outline" onClick={close} disabled={pending}>
            取消
          </Button>
        }
        footer={
          <Button
            disabled={pending || !approvalNote.trim()}
            onClick={() =>
              run({
                action: dialog === "approve" ? "approve" : "reject_approval",
                note: approvalNote.trim(),
              })
            }
          >
            {pending ? "提交中…" : dialog === "approve" ? "确认审批通过" : "确认退回"}
          </Button>
        }
      >
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="approval-note">
            {dialog === "approve" ? "审批核验意见" : "退回修改原因（仅影响当前目标任务）"}
          </Label>
          <Textarea
            id="approval-note"
            rows={3}
            maxLength={300}
            value={approvalNote}
            onChange={(event) => setApprovalNote(event.target.value)}
            placeholder={
              dialog === "approve"
                ? "例如：文案、素材授权与本渠道专属短链核验通过"
                : "例如：该平台文案需精简，退回修改"
            }
          />
        </div>
        {actionError ? (
          <p role="alert" className="text-sm text-[#A42C25]">
            {actionError}
          </p>
        ) : null}
      </AppDialog>

      <AppDialog
        open={dialog === "assets"}
        onOpenChange={(next) => {
          if (!next) close();
        }}
        title="锁定授权素材（图片 / 视频）"
        footerLeft={
          <Button variant="outline" onClick={close}>
            关闭
          </Button>
        }
      >
        <ul className="flex flex-col gap-3">
          {task.version.assets.map((asset) => (
            <li key={asset.id} className="flex flex-col gap-1.5">
              {asset.kind === "video" || isVideoMimeType(asset.mimeType) ? (
                // biome-ignore lint/a11y/useMediaCaption: 锁定视频预览
                <video
                  src={asset.url}
                  controls
                  preload="metadata"
                  className="h-36 w-64 rounded-md border bg-black object-cover"
                />
              ) : (
                // biome-ignore lint/performance/noImgElement: 素材图来自本站，尺寸不固定
                <img
                  src={asset.url}
                  alt={asset.licenseSource}
                  className="h-24 w-40 rounded-md border object-cover"
                />
              )}
              <div className="flex flex-wrap items-center gap-3 text-xs">
                <span>
                  {asset.licenseSource} ·{" "}
                  {asset.licenseType === "long_term"
                    ? "长期授权"
                    : `许可至 ${formatDate(asset.licenseValidUntil)}`}
                </span>
                <a href={asset.url} download className="text-[#095DC2] hover:underline">
                  下载原文件 ↗
                </a>
              </div>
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

      <AppDialog
        open={dialog === "phone_publish"}
        onOpenChange={(next) => {
          if (!next && !pending) close();
        }}
        size="sm"
        title="确认通过真机直接发布"
        description={`${task.code} · ${task.account.displayName}（${task.account.handle}）· 锁定稿件 v${task.version.versionNo}`}
        footerLeft={
          <Button variant="outline" onClick={close} disabled={pending}>
            取消
          </Button>
        }
        footer={
          <Button disabled={pending} onClick={() => void runPhonePublish("publish")}>
            {phonePendingMode === "publish" ? "手机正在发布…" : "确认在手机上直接发布"}
          </Button>
        }
      >
        <p className="text-sm leading-relaxed">
          确认后将调用本机 instaHub 把锁定素材、英文文案
          {task.promotion?.derivedUrl ? "与专属推广短链" : ""}推送至已连接手机并<strong>直接点击发布</strong>
          ；拿到平台返回的原帖链接后会自动登记回执。
        </p>
        <Notice tone="info">
          请确认当前 USB 手机上登录的账号与本任务目标账号（{task.account.handle}）一致，且手机处于解锁状态。
        </Notice>
        {actionError ? (
          <p role="alert" className="text-sm text-[#A42C25]">
            {actionError}
          </p>
        ) : null}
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
