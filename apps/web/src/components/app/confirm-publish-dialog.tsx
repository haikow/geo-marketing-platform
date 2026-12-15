"use client";

// 确认发布 / 多目标批量提交审批（PRD 3.4.7 / V4.11.6 MVP-08/09）：
// 员工在这里看到实际要发出去的文案、图片/视频素材、全部目标平台/版位、排期时间和各渠道专属短链，
// 勾选核验后可一键确认建立发布任务，或提交进入目标级待人工审批队列。

import type { ChannelAccountView, ContentVersionView, PublishTaskView } from "@geo-platform/core";
import {
  ACCOUNT_TIME_ZONE,
  APPROVAL_STATUS_LABELS,
  type AppPromotionConfig,
  INTEGRATION_STATUS_LABELS,
  isVideoMimeType,
  PROMOTION_ENTRY_LABELS,
  PROMOTION_MODE_LABELS,
  type PromotionEntryType,
  type PromotionMode,
  PUBLISH_MODE_LABELS,
  PUBLISH_PLACEMENT_LABELS,
  type PublishPlacement,
  SOURCE_TYPE_LABELS,
  TRAFFIC_TYPE_LABELS,
  type TrafficType,
} from "@geo-platform/shared";
import Link from "next/link";
import { useRef, useState } from "react";
import { AppDialog } from "@/components/app/app-dialog";
import { StatusPill } from "@/components/app/status-pill";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { api, errorDetails, errorMessage, type Jsonified } from "@/lib/api-client";
import { taskHref } from "@/lib/links";
import { generateUuid } from "@/lib/request-key";
import { formatUtcTime } from "@/lib/schedule-time";

export type ConfirmSchedule =
  | { type: "now" }
  | {
      type: "at";
      localDate: string;
      localTime: string;
      ambiguity: "earlier" | "later" | null;
      utc: Date | null;
    };

export interface ResolvedConfirmTarget {
  account: ChannelAccountView;
  placement: PublishPlacement;
  storySemiAuto: boolean;
  publishMode: "manual" | "api";
  trafficType: TrafficType;
  schedule: ConfirmSchedule;
  derivedUrl: string | null;
}

interface ConfirmPublishDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  content: { code: string; sourceType: "manual" | "ai"; version: ContentVersionView };
  targets: ResolvedConfirmTarget[];
  /** 当前生效的产品事实版本，写在“核对依据”里；没配置时为空 */
  factLabel: string | null;
  /** 稿件绑定的 App 推广入口；普通内容为空。确认时它被锁定到各目标任务上 */
  promotion: {
    entryType: PromotionEntryType;
    entryCode: string;
    mode?: PromotionMode;
    integrationStatus: AppPromotionConfig["integrationStatus"];
    masterCode?: string | null;
    configVersion?: number | null;
    verificationStatus?: "pending_test" | "verified" | null;
  } | null;
  /** 服务端拒绝了这次确认：关掉弹窗，把原因交给页面显示 */
  onFailed: (failure: { message: string; ambiguous: boolean }) => void;
  onCreated: (taskIds: string[]) => void;
}

export function ConfirmPublishDialog({
  open,
  onOpenChange,
  content,
  targets,
  promotion,
  factLabel,
  onFailed,
  onCreated,
}: ConfirmPublishDialogProps) {
  const [checked, setChecked] = useState(false);
  const [requireApproval, setRequireApproval] = useState(false);
  const [tried, setTried] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [createdTasks, setCreatedTasks] = useState<Jsonified<PublishTaskView>[] | null>(null);
  const requestId = useRef(generateUuid());
  const version = content.version;

  async function submit() {
    if (!checked) {
      setTried(true);
      return;
    }
    if (submitting) return;
    setSubmitting(true);
    try {
      const createdList = await api<Jsonified<PublishTaskView>[]>("/api/v1/publish/confirm-batch", {
        method: "POST",
        body: JSON.stringify({
          requestId: requestId.current,
          versionId: version.id,
          requireApproval,
          targets: targets.map((item) => ({
            accountId: item.account.id,
            placement: item.placement,
            storySemiAuto: item.storySemiAuto,
            publishMode: item.publishMode,
            trafficType: item.trafficType,
            schedule:
              item.schedule.type === "now"
                ? { type: "now" }
                : {
                    type: "at",
                    localDate: item.schedule.localDate,
                    localTime: item.schedule.localTime,
                    ...(item.schedule.ambiguity ? { ambiguity: item.schedule.ambiguity } : {}),
                  },
          })),
          checklist: {
            copyReviewed: true,
            factsReviewed: true,
            assetsReviewed: true,
            riskReviewed: true,
          },
        }),
      });
      setCreatedTasks(createdList);
      onCreated(createdList.map((t) => t.id));
    } catch (error) {
      const details = errorDetails(error) as { kind?: string } | undefined;
      onFailed({ message: errorMessage(error), ambiguous: details?.kind === "ambiguous" });
      onOpenChange(false);
    } finally {
      setSubmitting(false);
    }
  }

  function changeOpen(next: boolean) {
    if (submitting) return;
    if (next) {
      requestId.current = generateUuid();
      setChecked(false);
      setRequireApproval(false);
      setTried(false);
      setCreatedTasks(null);
    }
    onOpenChange(next);
  }

  const created = createdTasks !== null && createdTasks.length > 0;
  const firstCreated = createdTasks?.[0] ?? null;

  return (
    <AppDialog
      open={open}
      onOpenChange={changeOpen}
      size="lg"
      title={
        submitting
          ? "发布确认提交中"
          : created
            ? `已创建 ${createdTasks.length} 个目标发布任务`
            : targets.length > 1
              ? `确认多目标发布（${targets.length} 个平台 / 版位）`
              : "确认发布"
      }
      dismissible={!submitting && !created}
      description={
        <>
          {`${SOURCE_TYPE_LABELS[content.sourceType]}稿 ${content.code} / v${version.versionNo} · 共 ${targets.length} 个发布目标`}
          <br />
          {`核对目标账号、版位、文案、素材授权与时间${promotion ? "；App 推广另锁定各渠道专属短链" : ""}。`}
        </>
      }
      footer={
        created ? (
          <>
            <Button variant="outline" render={<Link href="/" />} nativeButton={false}>
              返回本人内容
            </Button>
            {createdTasks.length === 1 && firstCreated ? (
              <Button render={<Link href={taskHref(firstCreated.id)} />} nativeButton={false}>
                查看发布任务
              </Button>
            ) : (
              <Button render={<Link href="/tasks" />} nativeButton={false}>
                前往发布任务列表
              </Button>
            )}
          </>
        ) : submitting ? (
          <Button disabled>提交中…</Button>
        ) : (
          <>
            <Button variant="outline" onClick={() => changeOpen(false)}>
              返回编辑
            </Button>
            <Button onClick={submit}>{requireApproval ? "提交目标级人工审批" : "确认发布"}</Button>
          </>
        )
      }
    >
      <section className="flex flex-col gap-1.5 rounded-md border border-[#DFE8F2] bg-[#F6F9FD] p-4">
        {version.title ? <p className="text-base font-bold text-[#193F63]">{version.title}</p> : null}
        <p className="line-clamp-4 whitespace-pre-wrap text-sm text-[#405C76]">{version.body}</p>
        {version.assets.length > 0 ? (
          <div className="mt-2 flex flex-wrap gap-2">
            {version.assets.map((asset) =>
              asset.kind === "video" || isVideoMimeType(asset.mimeType) ? (
                // biome-ignore lint/a11y/useMediaCaption: 确认前视频预览
                <video
                  key={asset.id}
                  src={asset.url}
                  controls
                  preload="metadata"
                  className="h-20 w-32 rounded-md border bg-black object-cover"
                />
              ) : (
                // biome-ignore lint/performance/noImgElement: 素材图来自本站，尺寸不固定
                <img
                  key={asset.id}
                  src={asset.url}
                  alt=""
                  className="size-16 rounded-md border object-cover"
                />
              ),
            )}
          </div>
        ) : null}
        <p className="mt-1 text-[13px] text-[#45617B]">
          授权素材 {version.assets.map((asset) => asset.licenseSource).join("、") || "未选择"} · 许可记录有效
        </p>
      </section>

      {created ? (
        <section className="flex flex-col gap-2 rounded-md border border-[#CFE4D8] bg-[#F2FBF6] p-4">
          <p className="text-sm font-bold text-[#146B49]">已建立的目标发布实例：</p>
          <ul className="flex flex-col gap-2 text-xs">
            {createdTasks.map((task) => (
              <li
                key={task.id}
                className="flex flex-wrap items-center justify-between gap-2 rounded border border-[#DCEEE3] bg-white px-3 py-2"
              >
                <div className="flex flex-col gap-0.5">
                  <span className="font-medium text-[#17233D]">
                    {task.code} · {task.account.displayName} · {PUBLISH_PLACEMENT_LABELS[task.placement]}
                  </span>
                  {task.promotion?.derivedUrl ? (
                    <code className="font-mono text-[11px] break-all text-[#0F3D7A]">
                      {task.promotion.derivedUrl}
                    </code>
                  ) : null}
                </div>
                <div className="flex items-center gap-2">
                  <StatusPill tone={task.approvalStatus === "approved" ? "success" : "info"}>
                    {APPROVAL_STATUS_LABELS[task.approvalStatus]}
                  </StatusPill>
                  <Button
                    size="sm"
                    variant="outline"
                    render={<Link href={taskHref(task.id)} />}
                    nativeButton={false}
                  >
                    查看
                  </Button>
                </div>
              </li>
            ))}
          </ul>
        </section>
      ) : (
        <section className="flex flex-col gap-2 rounded-md border border-[#DFE8F2] bg-white p-3.5">
          <p className="text-xs font-bold text-[#1D406B]">本次锁定的发布目标清单（{targets.length}）</p>
          <ul className="flex flex-col gap-2 text-xs text-[#284D71]">
            {targets.map((item) => {
              const scheduleText =
                item.schedule.type === "now"
                  ? "立即"
                  : `定时 ${item.schedule.localDate} ${item.schedule.localTime}（${ACCOUNT_TIME_ZONE}${item.schedule.utc ? ` / ${formatUtcTime(item.schedule.utc)} UTC` : ""}）`;
              return (
                <li
                  key={`${item.account.id}:${item.placement}`}
                  className="flex flex-col gap-1 rounded bg-[#F6F9FD] px-3 py-2"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-bold text-[#172E4B]">
                      {item.account.displayName} · {PUBLISH_PLACEMENT_LABELS[item.placement]}
                    </span>
                    <span className="text-[#45617B]">
                      {TRAFFIC_TYPE_LABELS[item.trafficType]} ·{" "}
                      {item.storySemiAuto ? "贴纸半自动" : PUBLISH_MODE_LABELS[item.publishMode]} ·{" "}
                      {scheduleText}
                    </span>
                  </div>
                  {item.derivedUrl ? (
                    <code className="font-mono text-[11px] break-all text-[#0F3D7A]">
                      将锁定专属短链：{item.derivedUrl}&amp;pub=PUB-xxxx
                    </code>
                  ) : null}
                </li>
              );
            })}
          </ul>
        </section>
      )}

      {promotion && !created ? (
        <section className="flex flex-col gap-1 rounded-md border border-[#DBE7F8] bg-[#F1F7FF] p-3.5 text-[13px] text-[#45617B]">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-sm font-bold text-[#1D406B]">
              App 推广 ·{" "}
              {promotion.masterCode
                ? `${promotion.masterCode}（配置 v${promotion.configVersion ?? 1}）`
                : `${PROMOTION_ENTRY_LABELS[promotion.entryType]} ${promotion.entryCode}`}
              {promotion.mode ? ` · ${PROMOTION_MODE_LABELS[promotion.mode]}` : ""}
            </p>
            {promotion.verificationStatus ? (
              <StatusPill tone={promotion.verificationStatus === "verified" ? "success" : "danger"}>
                {promotion.verificationStatus === "verified" ? "双端试跳已核验" : "尚未登记试跳核验"}
              </StatusPill>
            ) : null}
          </div>
          <p>
            接入状态：{INTEGRATION_STATUS_LABELS[promotion.integrationStatus]}
            。确认后每个目标将独立生成带 ?src= 与 ?pub= 的锁定地址快照，后续修改不影响本次任务。
          </p>
        </section>
      ) : null}

      {!created ? (
        <section className="flex flex-col gap-2.5 rounded-md border border-[#DBE7F8] bg-[#F1F7FF] p-4">
          <Label className="font-normal">
            <Checkbox checked={checked} onCheckedChange={(value) => setChecked(value === true)} />
            <span className="text-[15px] font-bold text-[#1D406B]">
              我已核对实际文案、关键事实、素材许可、目标版位资格及风险
            </span>
          </Label>
          <Label className="font-normal text-xs text-[#284D71]">
            <Checkbox
              checked={requireApproval}
              onCheckedChange={(value) => setRequireApproval(value === true)}
            />
            <span>提交进入目标级待人工审批（逐个目标审批通过后再执行发布，未通过的目标不会误发）</span>
          </Label>
          <p className="text-[13px] text-[#45617B]">
            核对依据 · 产品事实 {factLabel ?? "未配置"} / 素材授权记录 / 目标级确认快照
          </p>
        </section>
      ) : null}

      {submitting ? (
        <p className="text-sm text-[#405C77]">正在锁定当前版本与各目标渠道计划，请勿重复提交。</p>
      ) : created ? (
        <p role="status" className="text-sm text-[#246B4C]">
          {requireApproval
            ? "各目标已进入待人工审批队列，可在任务详情页逐个审批通过或退回。"
            : "发布任务已就绪，可前往任务详情办理发帖并登记真实回执。"}
        </p>
      ) : tried && !checked ? (
        <p role="alert" className="text-sm text-[#AA4033]">
          请完成必需核验勾选。关键事实、权限或授权未通过时无法发布。
        </p>
      ) : null}
    </AppDialog>
  );
}
