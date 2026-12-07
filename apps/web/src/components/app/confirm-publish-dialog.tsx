"use client";

// 确认发布（PRD 3.4.7 / 交互原型 03.04）：员工在这里看到实际要发出去的文案、素材、账号、时间和方式，
// 勾选核验后提交。确认只表示建立了发布任务，不代表已经发布；提交期间不能重复提交。

import type { ChannelAccountView, ContentVersionView } from "@geo-platform/core";
import {
  ACCOUNT_TIME_ZONE,
  type AppPromotionConfig,
  INTEGRATION_STATUS_LABELS,
  PROMOTION_ENTRY_LABELS,
  type PromotionEntryType,
  PUBLISH_MODE_LABELS,
  SOURCE_TYPE_LABELS,
} from "@geo-platform/shared";
import Link from "next/link";
import { useRef, useState } from "react";
import { AppDialog } from "@/components/app/app-dialog";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { api, errorDetails, errorMessage, type Jsonified } from "@/lib/api-client";
import { taskHref } from "@/lib/links";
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

interface ConfirmPublishDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  content: { code: string; sourceType: "manual" | "ai"; version: ContentVersionView };
  account: ChannelAccountView | null;
  publishMode: "manual" | "api";
  schedule: ConfirmSchedule;
  /** 当前生效的产品事实版本，写在“核对依据”里；没配置时为空 */
  factLabel: string | null;
  /** 稿件绑定的 App 推广入口；普通内容为空。确认时它被锁定到任务上 */
  promotion: {
    entryType: PromotionEntryType;
    entryCode: string;
    integrationStatus: AppPromotionConfig["integrationStatus"];
  } | null;
  /** 服务端拒绝了这次确认：关掉弹窗，把原因交给页面显示 */
  onFailed: (failure: { message: string; ambiguous: boolean }) => void;
  onCreated: (taskId: string) => void;
}

export function ConfirmPublishDialog({
  open,
  onOpenChange,
  content,
  account,
  publishMode,
  schedule,
  promotion,
  factLabel,
  onFailed,
  onCreated,
}: ConfirmPublishDialogProps) {
  const [checked, setChecked] = useState(false);
  const [tried, setTried] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [createdTaskId, setCreatedTaskId] = useState<string | null>(null);
  // 每次打开都是一个新的幂等键；同一次确认里重试沿用同一个，不会重复建任务。
  const requestId = useRef(crypto.randomUUID());
  const version = content.version;

  const scheduleLine =
    schedule.type === "now"
      ? `立即 · ${publishMode === "manual" ? "确认后进入待人工办理" : "确认后尽快自动执行"} / ${PUBLISH_MODE_LABELS[publishMode]}`
      : `定时 · ${schedule.localDate} ${schedule.localTime}（${ACCOUNT_TIME_ZONE}）${schedule.utc ? `· ${formatUtcTime(schedule.utc)} UTC` : ""} / ${PUBLISH_MODE_LABELS[publishMode]}`;

  async function submit() {
    // 没勾核验就点确认：给出提示，不提交。服务端同样会核对，这里只是让员工当场看到原因。
    if (!checked) {
      setTried(true);
      return;
    }
    if (submitting) return;
    setSubmitting(true);
    try {
      const task = await api<Jsonified<{ id: string }>>("/api/v1/publish/confirm", {
        method: "POST",
        body: JSON.stringify({
          requestId: requestId.current,
          versionId: version.id,
          publishMode,
          schedule:
            schedule.type === "now"
              ? { type: "now" }
              : {
                  type: "at",
                  localDate: schedule.localDate,
                  localTime: schedule.localTime,
                  ...(schedule.ambiguity ? { ambiguity: schedule.ambiguity } : {}),
                },
          // 原型里是一个核验项；它同时代表四项核对都已做过（PRD 3.4.7）。
          checklist: {
            copyReviewed: true,
            factsReviewed: true,
            assetsReviewed: true,
            riskReviewed: true,
          },
        }),
      });
      setCreatedTaskId(task.id);
      onCreated(task.id);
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
      requestId.current = crypto.randomUUID();
      setChecked(false);
      setTried(false);
      setCreatedTaskId(null);
    }
    onOpenChange(next);
  }

  const created = createdTaskId !== null;

  return (
    <AppDialog
      open={open}
      onOpenChange={changeOpen}
      size="lg"
      title={submitting ? "发布确认提交中" : created ? "发布任务已创建" : "确认发布"}
      dismissible={!submitting && !created}
      description={
        <>
          {`${SOURCE_TYPE_LABELS[content.sourceType]}稿 ${content.code} / v${version.versionNo}${account ? ` · ${account.displayName} · ${account.market} / ${account.language}` : ""}`}
          <br />
          {`核对账号、文案、许可和时间${promotion ? "；App 推广另核对入口与接入状态" : ""}。`}
        </>
      }
      footer={
        created ? (
          <>
            <Button variant="outline" render={<Link href="/" />} nativeButton={false}>
              返回本人内容
            </Button>
            <Button render={<Link href={taskHref(createdTaskId)} />} nativeButton={false}>
              查看发布任务
            </Button>
          </>
        ) : submitting ? (
          <Button disabled>提交中…</Button>
        ) : (
          <>
            <Button variant="outline" onClick={() => changeOpen(false)}>
              返回编辑
            </Button>
            <Button onClick={submit}>确认发布</Button>
          </>
        )
      }
    >
      <section className="flex flex-col gap-1 rounded-md border border-[#DFE8F2] bg-[#F6F9FD] p-4">
        {version.title ? <p className="text-base font-bold text-[#193F63]">{version.title}</p> : null}
        <p className="line-clamp-4 whitespace-pre-wrap text-sm text-[#405C76]">{version.body}</p>
        {version.assets.length > 0 ? (
          <div className="mt-2 flex flex-wrap gap-2">
            {version.assets.map((asset) => (
              // biome-ignore lint/performance/noImgElement: 素材图来自本站，尺寸不固定
              <img key={asset.id} src={asset.url} alt="" className="size-16 rounded-md border object-cover" />
            ))}
          </div>
        ) : null}
        <p className="mt-1 text-[13px] text-[#45617B]">
          授权配图 {version.assets.map((asset) => asset.licenseSource).join("、") || "未选择"} · 许可记录有效
        </p>
      </section>

      <p className="text-sm text-[#284D71]">{scheduleLine}</p>

      {promotion ? (
        <section className="flex flex-col gap-1 rounded-md border border-[#DBE7F8] bg-[#F1F7FF] p-4 text-[13px] text-[#45617B]">
          <p className="text-sm font-bold text-[#1D406B]">
            App 推广 · {PROMOTION_ENTRY_LABELS[promotion.entryType]} {promotion.entryCode}
          </p>
          <p>
            接入状态：{INTEGRATION_STATUS_LABELS[promotion.integrationStatus]}
            。确认后这个入口锁定到任务上，之后修改接入配置不影响它。
          </p>
          {promotion.integrationStatus !== "verified" ? (
            <p className="text-[#8E302A]">
              落地页和商店跳转还没有核验，帖子里的推广链接可能打不开；请先找负责人完成接入。
            </p>
          ) : null}
        </section>
      ) : null}

      <section className="flex flex-col gap-2 rounded-md border border-[#DBE7F8] bg-[#F1F7FF] p-4">
        <Label className="font-normal">
          <Checkbox checked={checked} onCheckedChange={(value) => setChecked(value === true)} />
          <span className="text-[15px] font-bold text-[#1D406B]">
            我已核对实际文案、关键事实、素材许可、账号资格及风险
          </span>
        </Label>
        <p className="text-[13px] text-[#45617B]">
          核对依据 · 产品事实 {factLabel ?? "未配置"} / 素材授权记录 / 确认快照
        </p>
        <p className="text-[13px] text-[#45617B]">非关键措辞或获准外链须记录依据。</p>
      </section>

      {submitting ? (
        <p className="text-sm text-[#405C77]">正在锁定当前版本，确认按钮在处理期间不可重复提交。</p>
      ) : created ? (
        <p role="status" className="text-sm text-[#246B4C]">
          查看任务状态和真实原帖回执。
        </p>
      ) : tried && !checked ? (
        <p role="alert" className="text-sm text-[#AA4033]">
          请完成必需核验。关键事实、权限或授权未通过时无法发布。
        </p>
      ) : (
        <p className="text-sm text-[#405C77]">确认后锁定当前版本，可进入发布任务查询。</p>
      )}
    </AppDialog>
  );
}
