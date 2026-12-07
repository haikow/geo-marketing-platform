"use client";

// 核对 / 导入官方商店数据（交互原型 391-2）。以官方报告为证据：平台、状态、窗口和指标由填报人照报告填；
// 活动、归属层级和推广编号取自任务上锁定的配置。同一业务键只有一份有效结果，重复报告是更新，不相加。

import {
  STORE_REPORT_STATUS_LABELS,
  type StorePlatform,
  type StoreReportStatus,
  storeReportStatuses,
} from "@geo-platform/shared";
import { type ReactNode, useState } from "react";
import { toast } from "sonner";
import { AppDialog } from "@/components/app/app-dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { api, errorDetails, errorMessage } from "@/lib/api-client";
import { useRequestKey } from "@/lib/request-key";

/** 说明卡片：浅灰蓝底，和交互原型一致。 */
const CARD = "rounded-md bg-[#F5F7FC] px-4 py-3 text-[13px] leading-[22px]";

function Field({ label, htmlFor, children }: { label: string; htmlFor: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-1">
      <Label htmlFor={htmlFor}>{label}</Label>
      {children}
    </div>
  );
}

/** 契约校验失败时服务端把每一条原因都带回来，逐条显示；其他错误只有一句。 */
function validationMessages(error: unknown): string[] {
  const details = errorDetails(error);
  if (Array.isArray(details)) {
    return details.map((issue) => (typeof issue?.message === "string" ? issue.message : "")).filter(Boolean);
  }
  return [errorMessage(error)];
}

/** 指标只能是 0 或正整数；留空表示官方没有回传，不猜成 0。 */
function metricValue(text: string, label: string, problems: string[]): number | null {
  if (text.trim() === "") return null;
  if (!/^\d+$/.test(text.trim())) {
    problems.push(`${label}请填 0 或正整数；官方没有回传就留空`);
    return null;
  }
  return Number(text);
}

interface StoreReportDialogProps {
  onOpenChange: (open: boolean) => void;
  taskId: string;
  taskCode: string;
  /** 统计窗口（发布那天的上海自然日），作为官方窗口的默认值 */
  windowDay: string;
  /** 在共用主页汇总里登记：记到活动级，不分摊给帖子 */
  campaign: boolean;
  onSaved: () => void;
}

export function StoreReportDialog({
  onOpenChange,
  taskId,
  taskCode,
  windowDay,
  campaign,
  onSaved,
}: StoreReportDialogProps) {
  const [platform, setPlatform] = useState<StorePlatform>("ios");
  const [status, setStatus] = useState<StoreReportStatus>("verified");
  const [windowStart, setWindowStart] = useState(windowDay);
  const [windowEnd, setWindowEnd] = useState(windowDay);
  const [timezone, setTimezone] = useState("UTC");
  const [storeVisits, setStoreVisits] = useState("");
  const [installClicks, setInstallClicks] = useState("");
  const [installs, setInstalls] = useState("");
  const [source, setSource] = useState("");
  const [evidenceUrl, setEvidenceUrl] = useState("");
  const [note, setNote] = useState("");
  // 正在提交的是哪一个按钮：两个提交按钮不能同时进行。
  const [submitting, setSubmitting] = useState<"save" | "defer" | null>(null);
  const [errors, setErrors] = useState<string[]>([]);
  const requestKey = useRequestKey();

  async function submit(keepPending: boolean) {
    if (submitting) return;
    const problems: string[] = [];
    const body = {
      taskId,
      platform,
      campaign,
      pending: keepPending,
      // “保留下载归因待验”只记状态，窗口按统计窗口算，指标一律留空。
      ...(keepPending
        ? {}
        : {
            status,
            windowStart,
            windowEnd,
            windowTimezone: timezone.trim(),
            storeVisits: metricValue(storeVisits, "商店访问", problems),
            // 点击安装只有 Android 有；iOS 填的是归因首次下载。
            installClicks: platform === "android" ? metricValue(installClicks, "点击安装", problems) : null,
            installs: metricValue(installs, platform === "ios" ? "归因首次下载" : "完成安装", problems),
            source: source.trim(),
            evidenceUrl: evidenceUrl.trim(),
            note: note.trim(),
          }),
    };
    if (problems.length > 0) {
      setErrors(problems);
      return;
    }
    setSubmitting(keepPending ? "defer" : "save");
    setErrors([]);
    const name = platform === "ios" ? "App Store" : "Google Play";
    try {
      await api("/api/v1/promotion/reports", {
        method: "POST",
        body: JSON.stringify({ requestId: requestKey(body), ...body }),
      });
      toast.success(keepPending ? `已把 ${name} 的下载归因记为待验` : `已保存 ${name} 的官方结果`);
      onOpenChange(false);
      onSaved();
    } catch (error) {
      setErrors(validationMessages(error));
    } finally {
      setSubmitting(null);
    }
  }

  const busy = submitting !== null;
  const installLabel = platform === "ios" ? "归因首次下载" : "完成安装";

  return (
    <AppDialog
      open
      onOpenChange={(next) => {
        if (!busy) onOpenChange(next);
      }}
      size="lg"
      className="sm:max-w-[960px]"
      titleClassName="text-[22px]"
      title="核对 / 导入官方商店数据"
      description={`${taskCode}${campaign ? " · 共用主页汇总（记到活动级）" : ""}：以真实首发账号的官方报告为证据，保存不会改动商店那边的数据。`}
      footerLeft={
        <Button variant="outline" onClick={() => onOpenChange(false)} disabled={busy}>
          取消
        </Button>
      }
      footer={
        <>
          <Button variant="outline" onClick={() => submit(true)} disabled={busy}>
            {submitting === "defer" ? "保存中…" : "保留下载归因待验"}
          </Button>
          <Button onClick={() => submit(false)} disabled={busy}>
            {submitting === "save" ? "保存中…" : "保存核验结果"}
          </Button>
        </>
      }
    >
      <div className="grid gap-3 sm:grid-cols-2">
        <div className={CARD}>
          <p className="font-bold">官方报告与适用范围</p>
          <p>选择 App Store Connect / Play Console；附官方导出或截图及核验说明。</p>
          <p>核对实际 App、来源窗口/时区、指标原名、用户/次数单位、新用户筛选和归属层级。</p>
        </div>
        <div className={CARD}>
          <p className="font-bold">状态、去重与更正</p>
          <p>已核验 / 待回传 / 样本不足 / 未接入或无权限 / 取数失败，缺值为空。</p>
          <p>
            同
            App+指标+活动+筛选+窗口只有一份有效结果；换任务/填报人/批次不新增下载量。重复报告更新并保留历史，累计或重叠窗口不相加。
          </p>
        </div>
        <div className={CARD}>
          <p className="font-bold">iOS · 活动链接与首次下载</p>
          <p>核对活动来源及归因首次下载；未回传、活动/指标门槛不足分开标记，不混在一起。</p>
        </div>
        <div className={CARD}>
          <p className="font-bold">Android · 访问、安装点击与完成安装</p>
          <p>
            完成安装核对 Statistics / 导出中的 Store listing acquisitions
            及新用户筛选；点击安装单列，不代替安装。
          </p>
        </div>
      </div>

      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="商店平台" htmlFor="report-platform">
          <Select
            id="report-platform"
            value={platform}
            disabled={busy}
            onChange={(event) => setPlatform(event.target.value === "android" ? "android" : "ios")}
          >
            <option value="ios">iOS · App Store</option>
            <option value="android">Android · Google Play</option>
          </Select>
        </Field>
        <Field label="结果状态" htmlFor="report-status">
          <Select
            id="report-status"
            value={status}
            disabled={busy}
            onChange={(event) => setStatus(event.target.value as StoreReportStatus)}
          >
            {storeReportStatuses.map((value) => (
              <option key={value} value={value}>
                {STORE_REPORT_STATUS_LABELS[value]}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="统计窗口开始" htmlFor="report-start">
          <Input
            id="report-start"
            type="date"
            value={windowStart}
            disabled={busy}
            onChange={(event) => setWindowStart(event.target.value)}
          />
        </Field>
        <Field label="统计窗口结束" htmlFor="report-end">
          <Input
            id="report-end"
            type="date"
            value={windowEnd}
            disabled={busy}
            onChange={(event) => setWindowEnd(event.target.value)}
          />
        </Field>
        <Field label="窗口时区（照官方报告填）" htmlFor="report-timezone">
          <Input
            id="report-timezone"
            list="report-timezones"
            value={timezone}
            disabled={busy}
            onChange={(event) => setTimezone(event.target.value)}
          />
          <datalist id="report-timezones">
            <option value="UTC" />
            <option value="America/Los_Angeles" />
            <option value="America/New_York" />
            <option value="Europe/London" />
            <option value="Asia/Tokyo" />
          </datalist>
        </Field>
        <Field label={platform === "ios" ? "商店页面访问" : "商店访问"} htmlFor="report-visits">
          <Input
            id="report-visits"
            type="number"
            min={0}
            step={1}
            inputMode="numeric"
            placeholder="没有回传就留空"
            value={storeVisits}
            disabled={busy}
            onChange={(event) => setStoreVisits(event.target.value)}
          />
        </Field>
        {platform === "android" ? (
          <Field label="点击安装（单列，不代替安装）" htmlFor="report-install-clicks">
            <Input
              id="report-install-clicks"
              type="number"
              min={0}
              step={1}
              inputMode="numeric"
              placeholder="没有回传就留空"
              value={installClicks}
              disabled={busy}
              onChange={(event) => setInstallClicks(event.target.value)}
            />
          </Field>
        ) : null}
        <Field label={installLabel} htmlFor="report-installs">
          <Input
            id="report-installs"
            type="number"
            min={0}
            step={1}
            inputMode="numeric"
            placeholder="没有回传就留空"
            value={installs}
            disabled={busy}
            onChange={(event) => setInstalls(event.target.value)}
          />
        </Field>
        <Field label="来源（App Store Connect / Play Console）" htmlFor="report-source">
          <Input
            id="report-source"
            value={source}
            maxLength={60}
            disabled={busy}
            onChange={(event) => setSource(event.target.value)}
          />
        </Field>
        <Field label="官方导出或截图的链接（可选）" htmlFor="report-evidence">
          <Input
            id="report-evidence"
            type="url"
            value={evidenceUrl}
            maxLength={500}
            disabled={busy}
            onChange={(event) => setEvidenceUrl(event.target.value)}
          />
        </Field>
      </div>
      <Field label="说明（核验依据；没有链接时必须写）" htmlFor="report-note">
        <Textarea
          id="report-note"
          rows={2}
          maxLength={1000}
          value={note}
          disabled={busy}
          onChange={(event) => setNote(event.target.value)}
        />
      </Field>
      {errors.length > 0 ? (
        <ul role="alert" className="list-disc pl-5 text-[#A42C25]">
          {errors.map((message) => (
            <li key={message}>{message}</li>
          ))}
        </ul>
      ) : null}
    </AppDialog>
  );
}
