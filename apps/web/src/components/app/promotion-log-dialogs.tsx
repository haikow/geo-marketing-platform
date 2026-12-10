"use client";

// V4.11.6 运营总览与任务漏斗共用查看 / 导入弹窗：
// 1. ClickLogDialog：第一方有效访问、渠道尾缀、观察 Referer、设备 OS 与目标商店记录（393-12）
// 2. OverviewSourcesDialog：官方数据来源与引用任务清单（391-2）
// 3. OverviewFilterDialog：自定义日期区间（禁止晚于今天）与统一四区筛选（411-30）
// 4. SyncStatusDialog：数据源同步状态与分段验收门槛（452-12）
// 5. CsvReportImportDialog：官方商店 CSV 预览、业务键去重与核验导入（452-21）

import type {
  CsvImportResult,
  CsvPreviewResult,
  PromotionEventView,
  PromotionOverviewView,
  PromotionPlatformView,
  StoreReportView,
} from "@geo-platform/core";
import {
  addDaysYmd,
  INTEGRATION_STATUS_LABELS,
  isValidYmd,
  PROMOTION_ENTRY_LABELS,
  PUBLISH_PLACEMENT_LABELS,
  type PublishPlacement,
  publishPlacements,
  STORE_REPORT_STATUS_LABELS,
  type StorePlatform,
  TRAFFIC_TYPE_LABELS,
  type TrafficType,
} from "@geo-platform/shared";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { toast } from "sonner";
import { AppDialog } from "@/components/app/app-dialog";
import { cellClassName, DataTable } from "@/components/app/data-table";
import { Notice } from "@/components/app/notice";
import { StatusPill } from "@/components/app/status-pill";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { api, errorMessage, type Jsonified } from "@/lib/api-client";
import { formatDate, formatStamp } from "@/lib/format";
import { promotionHref } from "@/lib/links";
import { eventResultText, metricText, STORE_NAMES } from "@/lib/promotion";
import { useRequestKey } from "@/lib/request-key";

function isHttpUrl(value: string | null | undefined): value is string {
  return typeof value === "string" && /^https?:\/\//.test(value);
}

interface ClickLogDialogProps {
  onOpenChange: (open: boolean) => void;
  heading: string;
  entryLabel: string;
  campaignCode: string;
  postUrl: string | null;
  events: PromotionEventView[];
}

export function ClickLogDialog({
  onOpenChange,
  heading,
  entryLabel,
  campaignCode,
  postUrl,
  events,
}: ClickLogDialogProps) {
  return (
    <AppDialog
      open
      onOpenChange={onOpenChange}
      size="lg"
      className="sm:max-w-[940px]"
      titleClassName="text-[22px]"
      title="推广访问与商店跳转记录"
      footerLeft={<Button onClick={() => onOpenChange(false)}>关闭</Button>}
    >
      <p className="font-bold">{heading}</p>
      <p>
        推广编号：{entryLabel}　｜　活动：{campaignCode}
      </p>
      <p className="text-muted-foreground text-xs">
        自研第一方访问为唯一过程主源；机器人 UA、test=1
        试跳流量与重复点击均明确标注排除原因，不混入有效推广访问次数。
      </p>

      <p className="font-bold">最近记录（{events.length} 条，新的在前）</p>
      <DataTable
        head={["时间（上海）", "记录编号", "渠道 / 设备", "目标商店", "结果与口径"]}
        columns={["content", "content", "content", "content", "fill"]}
        empty={events.length === 0 ? "还没有访问或跳转记录" : undefined}
      >
        {events.map((event) => (
          <tr key={event.code}>
            <td className={cellClassName("whitespace-nowrap tabular-nums")}>
              {formatStamp(event.occurredAt)}
            </td>
            <td className={cellClassName("whitespace-nowrap font-mono text-xs")}>{event.code}</td>
            <td className={cellClassName("whitespace-nowrap text-xs")}>
              {event.sourceCode ?? (event.kind === "smart_visit" ? "未识别渠道" : "—")}
              {event.os ? ` / ${event.os}` : ""}
            </td>
            <td className={cellClassName("whitespace-nowrap text-xs")}>
              {event.platform
                ? STORE_NAMES[event.platform]
                : event.targetStore === "dual_store_page"
                  ? "双店选择页"
                  : "—"}
            </td>
            <td className={cellClassName()}>{eventResultText(event)}</td>
          </tr>
        ))}
      </DataTable>

      <p className="text-sm">
        原帖：
        {isHttpUrl(postUrl) ? (
          <a
            href={postUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="text-[#095DC2] hover:underline"
          >
            已登记的回执链接 ↗
          </a>
        ) : (
          "还没有登记有效回执"
        )}
      </p>
    </AppDialog>
  );
}

interface OverviewSourcesDialogProps {
  onOpenChange: (open: boolean) => void;
  overview: PromotionOverviewView;
  registrants: Record<StorePlatform, string | null>;
}

function sourceLines(platform: StorePlatform, report: StoreReportView | null, registrant: string | null) {
  if (!report) {
    return [`${STORE_NAMES[platform]}：还没有登记官方结果`];
  }
  const label = platform === "ios" ? "归因首次下载" : "实际获客";
  return [
    `${STORE_NAMES[platform]}：${STORE_REPORT_STATUS_LABELS[report.status]}`,
    `来源：${report.source || "暂缺"} ｜ 窗口：${report.window.start} 至 ${report.window.end} ${report.window.timezone} ｜ 更新：${formatDate(report.createdAt)} ｜ 登记人：${registrant ?? "—"}`,
    `${label} ${metricText(report.installs, report)}；商店访问 ${metricText(report.storeVisits, report)}`,
    `证据：${report.evidenceUrl ?? "暂缺"}${report.note ? ` · ${report.note}` : ""}`,
  ];
}

export function OverviewSourcesDialog({ onOpenChange, overview, registrants }: OverviewSourcesDialogProps) {
  const { config } = overview;
  return (
    <AppDialog
      open
      onOpenChange={onOpenChange}
      size="lg"
      className="sm:max-w-[900px]"
      titleClassName="text-[22px]"
      title="查看活动及官方数据来源"
      description={
        config
          ? `${config.appName} · ${config.campaignCode} · 接入状态：${INTEGRATION_STATUS_LABELS[config.integrationStatus]}`
          : "还没有配置 App 推广的接入信息"
      }
      footerLeft={<Button onClick={() => onOpenChange(false)}>关闭</Button>}
    >
      <p className="font-bold">引用当前活动的发布任务（{overview.tasks.length}）</p>
      <DataTable
        head={["任务", "入口粒度", "推广编号", "操作"]}
        columns={["content", "content", "content", "fill"]}
        empty={overview.tasks.length === 0 ? "还没有引用这个活动的发布任务" : undefined}
      >
        {overview.tasks.map((task) => (
          <tr key={task.id}>
            <td className={cellClassName("whitespace-nowrap")}>{task.code}</td>
            <td className={cellClassName("whitespace-nowrap")}>{PROMOTION_ENTRY_LABELS[task.entryType]}</td>
            <td className={cellClassName("whitespace-nowrap font-mono text-xs")}>{task.entryCode}</td>
            <td className={cellClassName()}>
              <Button
                variant="outline"
                size="sm"
                render={<Link href={promotionHref(task.id)} />}
                nativeButton={false}
              >
                查看任务推广链路
              </Button>
            </td>
          </tr>
        ))}
      </DataTable>

      <p className="mt-2 font-bold">最近官方结果与证据</p>
      <div className="grid gap-3 sm:grid-cols-2">
        {(["ios", "android"] as const).map((platform) => (
          <div key={platform} className="rounded-lg bg-[#F2F7FF] p-4 text-sm leading-[1.6] break-words">
            {sourceLines(platform, overview.reports[platform], registrants[platform]).map((line) => (
              <p key={line}>{line}</p>
            ))}
          </div>
        ))}
      </div>
      <p className="text-xs text-muted-foreground">
        唯一业务键不包含任务、员工、文件名或导入批次；重复或重叠窗口只保留最新核验版本，绝不按点击比例分摊共享下载量。
      </p>
    </AppDialog>
  );
}

interface OverviewFilterDialogProps {
  onOpenChange: (open: boolean) => void;
  overview: PromotionOverviewView;
  platforms: PromotionPlatformView[];
  today: string;
  brandName: string | null;
}

export function OverviewFilterDialog({
  onOpenChange,
  overview,
  platforms,
  today,
  brandName,
}: OverviewFilterDialogProps) {
  const router = useRouter();
  const [start, setStart] = useState(overview.period.effectiveStartDay || addDaysYmd(today, -6));
  const [end, setEnd] = useState(overview.period.effectiveEndDay || today);
  const [platform, setPlatform] = useState(overview.filters.platform ?? "all");
  const [contentId, setContentId] = useState(overview.filters.contentId ?? "all");
  const [account, setAccount] = useState(overview.filters.account ?? "all");
  const [placement, setPlacement] = useState<"all" | PublishPlacement>(overview.filters.placement ?? "all");
  const [trafficType, setTrafficType] = useState<"all" | TrafficType>(overview.filters.trafficType ?? "all");
  const [publishInstance, setPublishInstance] = useState(overview.filters.publishInstance ?? "all");
  const [coverageStatus, setCoverageStatus] = useState<
    "all" | "verified" | "pending" | "insufficient" | "no_access"
  >(overview.filters.coverageStatus ?? "all");
  const [mode, setMode] = useState<"all" | "direct" | "landing">(overview.filters.mode);
  const [sourceDetection, setSourceDetection] = useState<"all" | "valid_src" | "unrecognized">(
    overview.filters.sourceDetection,
  );
  const [error, setError] = useState<string | null>(null);

  function apply() {
    setError(null);
    if (!isValidYmd(start) || !isValidYmd(end)) {
      setError("请选择完整、有效的开始日期和结束日期");
      return;
    }
    if (start > end) {
      setError("开始日期不能晚于结束日期");
      return;
    }
    if (end > today) {
      setError("运营总览的结束日期不能晚于今天");
      return;
    }
    const qs = new URLSearchParams();
    const unchangedPeriod =
      start === overview.period.effectiveStartDay &&
      end === overview.period.effectiveEndDay &&
      overview.period.periodType !== "custom";
    if (unchangedPeriod) {
      qs.set("period", overview.period.periodType);
      if (overview.period.periodType !== "recent") qs.set("day", overview.period.startDay);
    } else {
      qs.set("period", "custom");
      qs.set("start", start);
      qs.set("end", end);
    }
    if (platform !== "all") qs.set("platform", platform);
    if (contentId !== "all") qs.set("contentId", contentId);
    if (account !== "all") qs.set("account", account);
    if (placement !== "all") qs.set("placement", placement);
    if (trafficType !== "all") qs.set("trafficType", trafficType);
    if (publishInstance !== "all") qs.set("publishInstance", publishInstance);
    if (coverageStatus !== "all") qs.set("coverageStatus", coverageStatus);
    if (mode !== "all") qs.set("mode", mode);
    if (sourceDetection !== "all") qs.set("sourceDetection", sourceDetection);
    onOpenChange(false);
    router.push(`/overview?${qs.toString()}`);
  }

  function resetAll() {
    onOpenChange(false);
    router.push("/overview");
  }

  return (
    <AppDialog
      open
      onOpenChange={onOpenChange}
      size="lg"
      className="sm:max-w-[760px]"
      titleClassName="text-[22px]"
      title="运营总览 · 自定义日期与四区统一筛选"
      description={`${brandName ?? "AIGUTTA"} · ${overview.config?.appName ?? "未配置 App"} · ${overview.config?.campaignCode ?? "—"}（上海自然日，结束日期不可晚于今天）`}
      footerLeft={
        <Button variant="outline" onClick={resetAll}>
          重置为最近 7 天
        </Button>
      }
      footer={
        <>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            取消
          </Button>
          <Button onClick={apply}>应用筛选</Button>
        </>
      }
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <div className="flex flex-col gap-1">
          <Label htmlFor="overview-start-date">开始日期（年 / 月 / 日）</Label>
          <Input
            id="overview-start-date"
            type="date"
            max={today}
            value={start}
            onChange={(e) => setStart(e.target.value)}
          />
        </div>
        <div className="flex flex-col gap-1">
          <Label htmlFor="overview-end-date">结束日期（年 / 月 / 日，不晚于今日）</Label>
          <Input
            id="overview-end-date"
            type="date"
            max={today}
            value={end}
            onChange={(e) => setEnd(e.target.value)}
          />
        </div>

        <div className="flex flex-col gap-1">
          <Label htmlFor="overview-platform-select">推广平台</Label>
          <select
            id="overview-platform-select"
            className="h-9 rounded-md border border-input bg-background px-2.5 text-sm"
            value={platform}
            onChange={(e) => setPlatform(e.target.value)}
          >
            <option value="all">全部平台</option>
            {platforms.map((p) => (
              <option key={p.sourceCode} value={p.sourceCode}>
                {p.displayName} ({p.sourceCode})
              </option>
            ))}
            <option value="unrecognized">未识别渠道（缺失 / 无效 src）</option>
          </select>
        </div>

        <div className="flex flex-col gap-1">
          <Label htmlFor="overview-content-select">视频 / 图文内容</Label>
          <select
            id="overview-content-select"
            className="h-9 rounded-md border border-input bg-background px-2.5 text-sm"
            value={contentId}
            onChange={(e) => setContentId(e.target.value)}
          >
            <option value="all">全部内容</option>
            {overview.filterOptions.contents.map((c) => (
              <option key={c.contentId} value={c.contentId}>
                {c.contentCode} · {c.title}
              </option>
            ))}
          </select>
        </div>

        <div className="flex flex-col gap-1">
          <Label htmlFor="overview-account-select">发布账号</Label>
          <select
            id="overview-account-select"
            className="h-9 rounded-md border border-input bg-background px-2.5 text-sm"
            value={account}
            onChange={(e) => setAccount(e.target.value)}
          >
            <option value="all">全部发布账号</option>
            {overview.filterOptions.accounts.map((acc) => (
              <option key={acc.id} value={acc.id}>
                {acc.displayName}（{acc.platform}）
              </option>
            ))}
          </select>
        </div>

        <div className="flex flex-col gap-1">
          <Label htmlFor="overview-placement-select">目标版位</Label>
          <select
            id="overview-placement-select"
            className="h-9 rounded-md border border-input bg-background px-2.5 text-sm"
            value={placement}
            onChange={(e) => setPlacement(e.target.value as "all" | PublishPlacement)}
          >
            <option value="all">全部版位</option>
            {publishPlacements.map((pl) => (
              <option key={pl} value={pl}>
                {PUBLISH_PLACEMENT_LABELS[pl]}
              </option>
            ))}
          </select>
        </div>

        <div className="flex flex-col gap-1">
          <Label htmlFor="overview-traffic-select">自然 / 付费流量</Label>
          <select
            id="overview-traffic-select"
            className="h-9 rounded-md border border-input bg-background px-2.5 text-sm"
            value={trafficType}
            onChange={(e) => setTrafficType(e.target.value as "all" | TrafficType)}
          >
            <option value="all">全部流量</option>
            <option value="organic">{TRAFFIC_TYPE_LABELS.organic}</option>
            <option value="paid">{TRAFFIC_TYPE_LABELS.paid}</option>
          </select>
        </div>

        <div className="flex flex-col gap-1">
          <Label htmlFor="overview-instance-select">发布实例（PUB-xxxx）</Label>
          <select
            id="overview-instance-select"
            className="h-9 rounded-md border border-input bg-background px-2.5 text-sm"
            value={publishInstance}
            onChange={(e) => setPublishInstance(e.target.value)}
          >
            <option value="all">全部发布实例</option>
            {overview.filterOptions.instances.map((inst) => (
              <option key={inst.taskCode} value={inst.taskCode}>
                {inst.taskCode} · {inst.platform} ·{" "}
                {PUBLISH_PLACEMENT_LABELS[inst.placement as PublishPlacement] ?? inst.placement}
              </option>
            ))}
          </select>
        </div>

        <div className="flex flex-col gap-1">
          <Label htmlFor="overview-coverage-select">数据覆盖状态</Label>
          <select
            id="overview-coverage-select"
            className="h-9 rounded-md border border-input bg-background px-2.5 text-sm"
            value={coverageStatus}
            onChange={(e) =>
              setCoverageStatus(
                e.target.value as "all" | "verified" | "pending" | "insufficient" | "no_access",
              )
            }
          >
            <option value="all">全部状态</option>
            <option value="verified">已核验数据</option>
            <option value="pending">官方待回传</option>
            <option value="insufficient">样本不足（阈值未披露）</option>
            <option value="no_access">暂无访问权限</option>
          </select>
        </div>

        <div className="flex flex-col gap-1">
          <Label htmlFor="overview-mode-select">推广分流方式</Label>
          <select
            id="overview-mode-select"
            className="h-9 rounded-md border border-input bg-background px-2.5 text-sm"
            value={mode}
            onChange={(e) => setMode(e.target.value as "all" | "direct" | "landing")}
          >
            <option value="all">全部方式</option>
            <option value="direct">智能直跳双店</option>
            <option value="landing">落地页中转</option>
          </select>
        </div>

        <div className="flex flex-col gap-1">
          <Label htmlFor="overview-source-select">来源识别方式</Label>
          <select
            id="overview-source-select"
            className="h-9 rounded-md border border-input bg-background px-2.5 text-sm"
            value={sourceDetection}
            onChange={(e) => setSourceDetection(e.target.value as "all" | "valid_src" | "unrecognized")}
          >
            <option value="all">全部访问</option>
            <option value="valid_src">有效 src 尾缀</option>
            <option value="unrecognized">未识别渠道异常</option>
          </select>
        </div>
      </div>

      <Notice>
        全页四个固定分析区共用当前筛选与统计窗口。App
        内整体保存事件、未拆到单平台的商店下载或无归因广告花费在细分筛选下将明确提示“不可归因”，绝不复制整体数字。
      </Notice>

      {error ? (
        <p role="alert" className="text-sm text-[#A42C25]">
          {error}
        </p>
      ) : null}
    </AppDialog>
  );
}

interface SyncStatusDialogProps {
  onOpenChange: (open: boolean) => void;
  overview: PromotionOverviewView;
  onOpenCsvImport: () => void;
}

export function SyncStatusDialog({ onOpenChange, overview, onOpenCsvImport }: SyncStatusDialogProps) {
  return (
    <AppDialog
      open
      onOpenChange={onOpenChange}
      size="lg"
      className="sm:max-w-[900px]"
      titleClassName="text-[22px]"
      title="数据源同步状态与分段验收门槛"
      description="自研第一方访问事件实时入库，不阻断任何合法商店跳转；外部数据源缺口保留待回传状态，不补零。"
      footerLeft={
        <Button variant="outline" onClick={onOpenCsvImport}>
          官方报表 CSV 预览与导入
        </Button>
      }
      footer={<Button onClick={() => onOpenChange(false)}>关闭</Button>}
    >
      <DataTable
        head={["数据源", "采集方式", "当前状态", "最新业务日 / 更新时间", "范围与说明"]}
        columns={["content", "content", "content", "content", "fill"]}
      >
        {overview.syncStates.map((item) => (
          <tr key={item.connectorKey}>
            <td className={cellClassName("whitespace-nowrap font-medium")}>{item.displayName}</td>
            <td className={cellClassName("whitespace-nowrap text-xs")}>
              {item.mode === "auto" ? "自动同步" : item.mode === "csv" ? "CSV / 自动" : "人工核验"}
            </td>
            <td className={cellClassName("whitespace-nowrap")}>
              <StatusPill
                tone={
                  item.status === "verified" ? "success" : item.status === "failed" ? "danger" : "neutral"
                }
              >
                {item.status === "verified"
                  ? "正常 / 已核验"
                  : item.status === "failed"
                    ? "同步异常"
                    : "待接入 / 待导入"}
              </StatusPill>
            </td>
            <td className={cellClassName("whitespace-nowrap text-xs")}>
              {item.latestBusinessDate ?? "—"}
              {item.lastSuccessAt && item.lastSuccessAt.getTime() > 0
                ? ` · ${formatDate(item.lastSuccessAt)}`
                : ""}
            </td>
            <td className={cellClassName("text-xs text-muted-foreground")}>
              {item.errorMessage ? `异常：${item.errorMessage}` : item.coverageNote}
            </td>
          </tr>
        ))}
      </DataTable>

      <div className="rounded-lg bg-[#F2F7FF] p-4 text-xs leading-relaxed text-[#17233D]">
        <p className="font-bold">按顺序放行门槛（PRD 6.1）</p>
        <p>① 首方 /r 智能推广短链双端真实试跳（iOS / Android / 未知设备双店页，同编号回查官方目标）</p>
        <p>② 四区运营看板与官方商店报表核对（支持 CSV 归一化预览、去重与更正兜底）</p>
        <p>③ 前两步通过后再按获准版位开放定时 API 发布</p>
      </div>
    </AppDialog>
  );
}

interface CsvReportImportDialogProps {
  onOpenChange: (open: boolean) => void;
  config: { appId?: string; appName: string; campaignCode: string } | null;
  today: string;
  onImported: () => void;
}

export function CsvReportImportDialog({
  onOpenChange,
  config,
  today,
  onImported,
}: CsvReportImportDialogProps) {
  const sampleApp = config?.appId || "GUTTA_APP";
  const sampleCampaign = config?.campaignCode || "CAMP-APP-US";
  const sampleStart = addDaysYmd(today, -6);
  const defaultTemplate = [
    "store,app,campaign,scope,source_code,metric,start,end,timezone,value,status,evidence",
    `ios,${sampleApp},${sampleCampaign},shared,,First Time Downloads,${sampleStart},${today},Asia/Shanghai,8,verified,ASC-${sampleCampaign}.csv`,
    `android,${sampleApp},${sampleCampaign},shared,,Store listing acquisitions,${sampleStart},${today},Asia/Shanghai,5,verified,PLAY-${sampleCampaign}.csv`,
  ].join("\n");

  const [csvText, setCsvText] = useState(defaultTemplate);
  const [preview, setPreview] = useState<Jsonified<CsvPreviewResult> | null>(null);
  const [checkedSource, setCheckedSource] = useState(false);
  const [note, setNote] = useState("核对官方导出原件与业务窗口后导入");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const requestKey = useRequestKey();

  async function runPreview() {
    if (pending) return;
    setPending(true);
    setError(null);
    try {
      const res = await api<Jsonified<CsvPreviewResult>>("/api/v1/promotion/reports/csv-preview", {
        method: "POST",
        body: JSON.stringify({ csv: csvText }),
      });
      setPreview(res);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setPending(false);
    }
  }

  async function runImport() {
    if (pending) return;
    if (!checkedSource) {
      setError("请先勾选确认已核验官方导出文件、App / 活动编号与统计窗口");
      return;
    }
    if (!note.trim()) {
      setError("请填写核验意见或更正原因");
      return;
    }
    setPending(true);
    setError(null);
    const body = { csv: csvText, note: note.trim() };
    try {
      const res = await api<Jsonified<CsvImportResult>>("/api/v1/promotion/reports/csv-import", {
        method: "POST",
        body: JSON.stringify({ requestId: requestKey(body), ...body }),
      });
      toast.success(
        `导入完成：新增 ${res.imported.added} 条，更正 ${res.imported.corrected} 条，跳过重复 ${res.imported.duplicates} 条`,
      );
      onImported();
      onOpenChange(false);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setPending(false);
    }
  }

  function downloadTemplateCsv() {
    const blob = new Blob([`\uFEFF${defaultTemplate}\n`], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `store-report-template-${sampleCampaign}.csv`;
    document.body.append(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  }

  return (
    <AppDialog
      open
      onOpenChange={(next) => {
        if (!pending) onOpenChange(next);
      }}
      size="lg"
      className="sm:max-w-[960px]"
      titleClassName="text-[22px]"
      title="官方商店报告 CSV · 预览校验与幂等导入"
      description="按真实业务键（活动 / 商店 / 归属范围 / 渠道 / 起止窗口 / 时区）去重：重复导入不叠加下载量，更正自动保留旧版本历史。"
      footerLeft={
        preview ? (
          <Button variant="outline" onClick={() => setPreview(null)} disabled={pending}>
            返回修改 CSV
          </Button>
        ) : (
          <Button variant="outline" onClick={downloadTemplateCsv} disabled={pending}>
            下载标准 CSV 模板
          </Button>
        )
      }
      footer={
        <>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={pending}>
            取消
          </Button>
          {preview ? (
            <Button
              onClick={runImport}
              disabled={pending || (preview.summary.ready === 0 && preview.summary.correction === 0)}
            >
              {pending ? "导入中…" : "核验并导入有效行"}
            </Button>
          ) : (
            <Button onClick={runPreview} disabled={pending || !csvText.trim()}>
              {pending ? "校验中…" : "预览校验"}
            </Button>
          )}
        </>
      }
    >
      {!preview ? (
        <div className="flex flex-col gap-3">
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="csv-file-upload">选择 CSV 文件（或直接在下方文本框粘贴）</Label>
            <Input
              id="csv-file-upload"
              type="file"
              accept=".csv,text/csv"
              disabled={pending}
              onChange={async (e) => {
                const file = e.target.files?.[0];
                if (file) {
                  const txt = await file.text();
                  setCsvText(txt);
                }
              }}
            />
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="csv-text-input">归一化 CSV 内容</Label>
            <Textarea
              id="csv-text-input"
              rows={7}
              className="font-mono text-xs"
              value={csvText}
              disabled={pending}
              onChange={(e) => setCsvText(e.target.value)}
            />
            <p className="text-xs text-muted-foreground">
              必填列：store, app, campaign, scope (shared / content / channel), source_code, metric (First
              Time Downloads / Store listing acquisitions), start, end, timezone, value, status,
              evidence；可选列：tracking_id。
            </p>
          </div>
        </div>
      ) : (
        <div className="flex flex-col gap-3">
          <div className="flex flex-wrap gap-3 rounded-md bg-[#F2F7FF] p-3 text-xs font-medium text-[#17233D]">
            <span>共 {preview.summary.total} 行</span>
            <span className="text-[#146B49]">可新增：{preview.summary.ready}</span>
            <span className="text-[#1157A3]">更正旧版：{preview.summary.correction}</span>
            <span className="text-[#516582]">重复跳过：{preview.summary.duplicate}</span>
            <span className="text-[#A42C25]">校验不通过：{preview.summary.invalid}</span>
          </div>

          <DataTable
            head={["行号", "商店 / 指标", "归属 / 窗口", "数值 / 状态", "校验结论"]}
            columns={["content", "content", "content", "content", "fill"]}
          >
            {preview.rows.map((r) => (
              <tr key={r.rowNumber}>
                <td className={cellClassName("whitespace-nowrap font-mono text-xs")}>#{r.rowNumber}</td>
                <td className={cellClassName("whitespace-nowrap text-xs")}>
                  {r.store} / {r.metric}
                </td>
                <td className={cellClassName("whitespace-nowrap text-xs")}>
                  {r.scope}
                  {r.sourceCode ? ` (${r.sourceCode})` : ""} · {r.start} ~ {r.end}
                </td>
                <td className={cellClassName("whitespace-nowrap font-mono text-xs")}>
                  {r.rawValue || "（空）"} / {r.status}
                </td>
                <td className={cellClassName("text-xs")}>
                  {r.outcome === "invalid" ? (
                    <span className="text-[#A42C25]">{r.errors.join("；")}</span>
                  ) : r.outcome === "duplicate" ? (
                    <span className="text-muted-foreground">重复记录 · 不新增</span>
                  ) : r.outcome === "correction" ? (
                    <span className="font-medium text-[#1157A3]">更正 · 自动保留原版本历史</span>
                  ) : (
                    <span className="font-medium text-[#146B49]">可导入</span>
                  )}
                </td>
              </tr>
            ))}
          </DataTable>

          <div className="flex flex-col gap-2 rounded-md border border-[#DBE7F8] bg-[#F7FAFF] p-3">
            <Label className="font-normal">
              <Checkbox checked={checkedSource} onCheckedChange={(v) => setCheckedSource(v === true)} />
              <span className="text-sm font-medium text-[#1D406B]">
                已核对官方导出原件、App / 活动映射、真实统计窗口及归属粒度（真实零填 0，待回传留空）
              </span>
            </Label>
            <Input
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="填写本次核验意见或更正原因"
            />
          </div>
        </div>
      )}

      {error ? (
        <p role="alert" className="text-sm text-[#A42C25]">
          {error}
        </p>
      ) : null}
    </AppDialog>
  );
}
