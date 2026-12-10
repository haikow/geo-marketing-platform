"use client";

// V4.11.6 运营总览（交互原型 271-2）：
// 默认展示最近 7 个自然日（含今日），支持日 / 周 / 月 / 年 / 上一期 / 下一期 / 自定义日期（禁止晚于今日）切换，
// 固定四个核心分析区（01 推广访问及获客总览 5 主卡 + 趋势；02 社交媒体推广效果排名；03 视频推广效果排名；04 访问设备系统分布）。

import type { PromotionEventView, PromotionOverviewView, PromotionPlatformView } from "@geo-platform/core";
import {
  addDaysYmd,
  INTEGRATION_STATUS_LABELS,
  IOS_FALLBACK_MODE_LABELS,
  type OverviewPeriodType,
  PROMOTION_MODE_LABELS,
  PUBLISH_PLACEMENT_LABELS,
  STORE_REPORT_STATUS_LABELS,
  type StorePlatform,
  TASK_STATUS_LABELS,
  type TaskStatus,
  TRAFFIC_TYPE_LABELS,
} from "@geo-platform/shared";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Fragment, useState } from "react";
import { cellClassName, DataTable } from "@/components/app/data-table";
import { Notice } from "@/components/app/notice";
import { PageHeader } from "@/components/app/page-header";
import { Panel } from "@/components/app/panel";
import { PlatformDictionaryDialog, PromotionConfigDialog } from "@/components/app/promotion-bind-dialogs";
import {
  ClickLogDialog,
  CsvReportImportDialog,
  OverviewFilterDialog,
  OverviewSourcesDialog,
  SyncStatusDialog,
} from "@/components/app/promotion-log-dialogs";
import { StatusPill } from "@/components/app/status-pill";
import { Button } from "@/components/ui/button";
import { taskHref } from "@/lib/links";

const KPI_CARD = "flex flex-col justify-between gap-2 rounded-xl border border-[#DCE6F5] bg-[#F6FAFF] p-4";
const TREND_MAX_BAR_PX = 112;

interface DisplayTrendBucket {
  key: string;
  axisLabel: string;
  rangeLabel: string;
  prevRangeLabel: string | null;
  future: boolean;
  validVisits: number | null;
  prevValidVisits: number | null;
}

function formatAxisDateLabel(
  startDay: string,
  key: string,
  granularity: "day" | "month",
  periodType: OverviewPeriodType,
): string {
  if (granularity === "month") {
    if (periodType === "year") {
      return `${Number(key.slice(5, 7))}月`;
    }
    return key.replace("-", "/");
  }
  return startDay.slice(5).replace("-", "/");
}

function formatRangeHumanLabel(
  startDay: string,
  endDay: string,
  key: string,
  granularity: "day" | "month",
): string {
  if (granularity === "month") {
    return `${key.slice(0, 4)} 年 ${Number(key.slice(5, 7))} 月`;
  }
  return startDay === endDay ? startDay : `${startDay} 至 ${endDay}`;
}

function buildDisplayTrendBuckets(
  trend: PromotionOverviewView["zone1"]["trend"],
  granularity: "day" | "month",
  periodType: OverviewPeriodType,
): DisplayTrendBucket[] {
  if (trend.length === 0) return [];
  // 超过 31 个日粒度点时按相邻日期合并展示，保证图表始终单行铺满、不折行
  const groupSize = granularity === "day" ? Math.max(1, Math.ceil(trend.length / 31)) : 1;
  const result: DisplayTrendBucket[] = [];

  for (let i = 0; i < trend.length; i += groupSize) {
    const slice = trend.slice(i, i + groupSize);
    const first = slice[0];
    const last = slice[slice.length - 1];
    if (!first || !last) continue;

    const allFuture = slice.every((item) => item.future);
    const activeItems = slice.filter((item) => !item.future && typeof item.validVisits === "number");
    const validVisits = allFuture
      ? null
      : activeItems.reduce((sum, item) => sum + (item.validVisits ?? 0), 0);

    const prevItems = slice.filter((item) => !item.future && typeof item.prevValidVisits === "number");
    const prevValidVisits =
      prevItems.length > 0 ? prevItems.reduce((sum, item) => sum + (item.prevValidVisits ?? 0), 0) : null;

    const prevLabels = slice
      .map((item) => item.prevLabel)
      .filter((val): val is string => typeof val === "string" && val.length > 0);
    const firstPrev = prevLabels[0] ?? null;
    const lastPrev = prevLabels.at(-1) ?? null;
    let prevRangeLabel: string | null = null;
    if (firstPrev && lastPrev) {
      if (granularity === "month") {
        prevRangeLabel = `${firstPrev.slice(0, 4)} 年 ${Number(firstPrev.slice(5, 7))} 月`;
      } else {
        prevRangeLabel = firstPrev === lastPrev ? firstPrev : `${firstPrev} 至 ${lastPrev}`;
      }
    }

    result.push({
      key: groupSize === 1 ? first.key : `${first.startDay}~${last.endDay}`,
      axisLabel: formatAxisDateLabel(first.startDay, first.key, granularity, periodType),
      rangeLabel: formatRangeHumanLabel(first.startDay, last.endDay, first.key, granularity),
      prevRangeLabel,
      future: allFuture,
      validVisits,
      prevValidVisits,
    });
  }

  return result;
}

function shiftPeriodAnchor(
  periodType: OverviewPeriodType,
  startDay: string,
  elapsedDays: number,
  direction: -1 | 1,
): { period: OverviewPeriodType; day?: string; start?: string; end?: string } {
  if (periodType === "day") {
    return { period: "day", day: addDaysYmd(startDay, direction) };
  }
  if (periodType === "week") {
    return { period: "week", day: addDaysYmd(startDay, direction * 7) };
  }
  if (periodType === "month") {
    const [yStr, mStr] = startDay.split("-");
    let y = Number(yStr);
    let m = Number(mStr) + direction;
    if (m < 1) {
      m = 12;
      y--;
    } else if (m > 12) {
      m = 1;
      y++;
    }
    return { period: "month", day: `${String(y).padStart(4, "0")}-${String(m).padStart(2, "0")}-01` };
  }
  if (periodType === "year") {
    const y = Number(startDay.slice(0, 4)) + direction;
    return { period: "year", day: `${String(y).padStart(4, "0")}-01-01` };
  }
  // recent / custom：按相同天数平移自定义区间
  const span = Math.max(1, elapsedDays);
  const nextStart = addDaysYmd(startDay, direction * span);
  const nextEnd = addDaysYmd(nextStart, span - 1);
  return { period: "custom", start: nextStart, end: nextEnd };
}

function formatComparisonText(
  label: string,
  comparable: boolean,
  baseline: number | null,
  deltaPctVal: number | null,
  reason: string | null,
): string {
  if (!comparable) return `${label}：不可比（${reason ?? "无对齐窗口"}）`;
  if (baseline === null) return `${label}：—`;
  if (baseline === 0) return `${label}：上期 0（新增）`;
  const sign = (deltaPctVal ?? 0) > 0 ? "+" : "";
  return `${label}：${baseline}（${sign}${deltaPctVal ?? 0}%）`;
}

function formatReportMetricDisplay(value: number | null, status: string): { main: string; badge: string } {
  if (status === "plain_store_clicks_only") {
    return { main: "—", badge: "普通商店页（仅统计点击）" };
  }
  if (status === "not_attributable") {
    return { main: "—", badge: "筛选维度不可归因" };
  }
  if (status === "unreported") {
    return { main: "—", badge: "未登记官方报表" };
  }
  if (status !== "verified") {
    const label =
      status in STORE_REPORT_STATUS_LABELS
        ? STORE_REPORT_STATUS_LABELS[status as keyof typeof STORE_REPORT_STATUS_LABELS]
        : status;
    return { main: "—", badge: label };
  }
  if (value === null) return { main: "—", badge: "官方未回传" };
  if (value === 0) return { main: "0", badge: "官方已确认 · 真实为零" };
  return { main: String(value), badge: "已核验" };
}

interface PromotionOverviewProps {
  overview: PromotionOverviewView;
  platforms: PromotionPlatformView[];
  isAdmin: boolean;
  today: string;
  brandName: string | null;
  events: PromotionEventView[];
  registrants: Record<StorePlatform, string | null>;
}

export function PromotionOverview({
  overview,
  platforms,
  isAdmin,
  today,
  brandName,
  events,
  registrants,
}: PromotionOverviewProps) {
  const router = useRouter();
  const [dialog, setDialog] = useState<
    "filter" | "sources" | "clicks" | "sync" | "csv" | "platforms" | "config" | null
  >(null);
  const [expandedContentId, setExpandedContentId] = useState<string | null>(null);

  const { config, period, filters, zone1, zone2, zone3, zone4 } = overview;

  const closeDialog = (next: boolean) => {
    if (!next) setDialog(null);
  };

  function buildOverviewUrl(patch: Record<string, string | null | undefined>): string {
    const qs = new URLSearchParams();
    const nextPeriod = patch.period ?? period.periodType;
    qs.set("period", nextPeriod);
    if ("day" in patch) {
      if (patch.day) qs.set("day", patch.day);
    } else if (nextPeriod !== "recent" && nextPeriod !== "custom") {
      qs.set("day", period.startDay);
    }
    if ("start" in patch) {
      if (patch.start) qs.set("start", patch.start);
    } else if (nextPeriod === "custom") {
      qs.set("start", period.effectiveStartDay);
    }
    if ("end" in patch) {
      if (patch.end) qs.set("end", patch.end);
    } else if (nextPeriod === "custom") {
      qs.set("end", period.effectiveEndDay);
    }

    const nextPlatform = "platform" in patch ? patch.platform : filters.platform;
    const nextContent = "contentId" in patch ? patch.contentId : filters.contentId;
    const nextAccount = "account" in patch ? patch.account : filters.account;
    const nextPlacement = "placement" in patch ? patch.placement : filters.placement;
    const nextTraffic = "trafficType" in patch ? patch.trafficType : filters.trafficType;
    const nextInstance = "publishInstance" in patch ? patch.publishInstance : filters.publishInstance;
    const nextCoverage = "coverageStatus" in patch ? patch.coverageStatus : filters.coverageStatus;
    const nextMode = "mode" in patch ? patch.mode : filters.mode;
    const nextSource = "sourceDetection" in patch ? patch.sourceDetection : filters.sourceDetection;
    const nextSort = "sortBy" in patch ? patch.sortBy : filters.sortBy;
    const nextVideoSort = "videoSortBy" in patch ? patch.videoSortBy : filters.videoSortBy;

    if (nextPlatform && nextPlatform !== "all") qs.set("platform", nextPlatform);
    if (nextContent && nextContent !== "all") qs.set("contentId", nextContent);
    if (nextAccount && nextAccount !== "all") qs.set("account", nextAccount);
    if (nextPlacement && nextPlacement !== "all") qs.set("placement", nextPlacement);
    if (nextTraffic && nextTraffic !== "all") qs.set("trafficType", nextTraffic);
    if (nextInstance && nextInstance !== "all") qs.set("publishInstance", nextInstance);
    if (nextCoverage && nextCoverage !== "all") qs.set("coverageStatus", nextCoverage);
    if (nextMode && nextMode !== "all") qs.set("mode", nextMode);
    if (nextSource && nextSource !== "all") qs.set("sourceDetection", nextSource);
    if (nextSort && nextSort !== "visits") qs.set("sortBy", nextSort);
    if (nextVideoSort && nextVideoSort !== "visits") qs.set("videoSortBy", nextVideoSort);

    return `/overview?${qs.toString()}`;
  }

  function switchPeriod(target: OverviewPeriodType) {
    if (target === "custom") {
      setDialog("filter");
      return;
    }
    if (target === "recent") {
      router.push(buildOverviewUrl({ period: "recent", day: null, start: null, end: null }));
      return;
    }
    router.push(buildOverviewUrl({ period: target, day: today, start: null, end: null }));
  }

  const nextCandidate = shiftPeriodAnchor(period.periodType, period.startDay, period.elapsedDays, 1);
  const nextDisabled =
    (nextCandidate.day && nextCandidate.day > today) ||
    (nextCandidate.start && nextCandidate.start > today) ||
    (nextCandidate.end && nextCandidate.period === "custom" && nextCandidate.end > today) ||
    period.endDay >= today;

  function stepPeriod(direction: -1 | 1) {
    const shifted = shiftPeriodAnchor(period.periodType, period.startDay, period.elapsedDays, direction);
    router.push(
      buildOverviewUrl({
        period: shifted.period,
        day: shifted.day ?? null,
        start: shifted.start ?? null,
        end: shifted.end ?? null,
      }),
    );
  }

  const hasActiveFilters = Boolean(
    filters.platform ||
      filters.contentId ||
      filters.account ||
      filters.placement !== "all" ||
      filters.trafficType !== "all" ||
      filters.publishInstance ||
      filters.coverageStatus !== "all" ||
      filters.mode !== "all" ||
      filters.sourceDetection !== "all" ||
      (period.periodType !== "recent" &&
        !(
          period.periodType === "custom" &&
          period.endDay === today &&
          period.startDay === addDaysYmd(today, -6)
        )),
  );

  const isRecent7d =
    period.periodType === "recent" ||
    (period.periodType === "custom" && period.endDay === today && period.startDay === addDaysYmd(today, -6));

  const iosDisplay = formatReportMetricDisplay(zone1.iosInstalls.value, zone1.iosInstalls.status);
  const androidDisplay = formatReportMetricDisplay(
    zone1.androidAcquisitions.value,
    zone1.androidAcquisitions.status,
  );
  const savesDisplay = formatReportMetricDisplay(
    zone1.firstSuccessfulSaves.value,
    zone1.firstSuccessfulSaves.status,
  );

  const displayTrend = buildDisplayTrendBuckets(zone1.trend, period.granularity, period.periodType);
  const hasPrevTrendSeries = displayTrend.some((b) => b.prevValidVisits !== null);
  const peakTrendVisits = Math.max(
    0,
    ...displayTrend.flatMap((b) => [b.validVisits ?? 0, b.prevValidVisits ?? 0]),
  );
  const trendScaleMax = Math.max(4, peakTrendVisits);
  const trendMidTick = peakTrendVisits > 1 ? Math.round(trendScaleMax / 2) : null;

  const trendSubtitle =
    period.periodType === "day"
      ? "单日视图汇总所选日期全天的真实推广点击（暂不拆分到小时）；切换到「最近 7 天」「周」或「月」可查看逐日变化。"
      : period.granularity === "month"
        ? "按月汇总推广短链真实点击（已过滤测试与预览机器人）；尚未到来的月份显示 —。"
        : "按天统计推广短链真实点击（已过滤测试与预览机器人）；应用商店下载按官方报表周期汇总，不拆分到每天。";

  const activeFilterChips: { key: string; label: string; clearPatch: Record<string, null> }[] = [];
  if (filters.platform) {
    const pName =
      filters.platform === "unrecognized"
        ? "未识别渠道"
        : (platforms.find((p) => p.sourceCode === filters.platform)?.displayName ?? filters.platform);
    activeFilterChips.push({
      key: "platform",
      label: `平台：${pName}`,
      clearPatch: { platform: null },
    });
  }
  if (filters.contentId) {
    const cInfo = overview.filterOptions.contents.find((c) => c.contentId === filters.contentId);
    activeFilterChips.push({
      key: "contentId",
      label: `内容：${cInfo ? `${cInfo.contentCode} ${cInfo.title}` : "已选内容"}`,
      clearPatch: { contentId: null },
    });
  }
  if (filters.account) {
    const accInfo = overview.filterOptions.accounts.find(
      (a) => a.id === filters.account || a.handle.toLowerCase() === filters.account?.toLowerCase(),
    );
    activeFilterChips.push({
      key: "account",
      label: `账号：${accInfo?.displayName ?? filters.account}`,
      clearPatch: { account: null },
    });
  }
  if (filters.placement !== "all") {
    activeFilterChips.push({
      key: "placement",
      label: `版位：${PUBLISH_PLACEMENT_LABELS[filters.placement]}`,
      clearPatch: { placement: null },
    });
  }
  if (filters.trafficType !== "all") {
    activeFilterChips.push({
      key: "trafficType",
      label: `流量：${TRAFFIC_TYPE_LABELS[filters.trafficType]}`,
      clearPatch: { trafficType: null },
    });
  }
  if (filters.publishInstance) {
    activeFilterChips.push({
      key: "publishInstance",
      label: `发布实例：${filters.publishInstance}`,
      clearPatch: { publishInstance: null },
    });
  }
  if (filters.coverageStatus !== "all") {
    activeFilterChips.push({
      key: "coverageStatus",
      label: `覆盖：${STORE_REPORT_STATUS_LABELS[filters.coverageStatus]}`,
      clearPatch: { coverageStatus: null },
    });
  }
  if (filters.mode !== "all") {
    activeFilterChips.push({
      key: "mode",
      label: `分流：${PROMOTION_MODE_LABELS[filters.mode]}`,
      clearPatch: { mode: null },
    });
  }
  if (filters.sourceDetection !== "all") {
    activeFilterChips.push({
      key: "sourceDetection",
      label: `识别：${filters.sourceDetection === "valid_src" ? "仅有效 src" : "仅未识别渠道"}`,
      clearPatch: { sourceDetection: null },
    });
  }

  return (
    <div className="flex flex-col gap-5">
      <PageHeader title="运营总览" description="查看各平台推广短链流量、应用商店获客与内容表现">
        <Button size="sm" render={<Link href="/contents/new" />} nativeButton={false}>
          创建推广内容
        </Button>
        <Button variant="outline" size="sm" render={<Link href="/" />} nativeButton={false}>
          本人内容列表
        </Button>
        <Button variant="outline" size="sm" onClick={() => setDialog("csv")}>
          官方报表 CSV 导入
        </Button>
        <Button
          variant="outline"
          size="sm"
          render={<a href="/api/v1/promotion/mappings?format=csv" />}
          nativeButton={false}
        >
          导出映射 CSV
        </Button>
        <Button variant="outline" size="sm" onClick={() => setDialog("sync")}>
          数据同步状态
        </Button>
        <Button variant="outline" size="sm" onClick={() => setDialog("clicks")}>
          访问与跳转明细
        </Button>
        {isAdmin ? (
          <>
            <Button variant="outline" size="sm" onClick={() => setDialog("config")}>
              App 推广配置
            </Button>
            <Button variant="outline" size="sm" onClick={() => setDialog("platforms")}>
              推广平台字典
            </Button>
          </>
        ) : null}
      </PageHeader>

      {/* 周期切换与统一筛选条（交互原型 271-2 / 411-30） */}
      <div className="flex flex-col gap-3 rounded-xl border border-border bg-card p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-1.5">
            <Button
              size="sm"
              variant={isRecent7d ? "default" : "outline"}
              onClick={() => switchPeriod("recent")}
            >
              最近 7 天
            </Button>
            {(
              [
                ["day", "日"],
                ["week", "周"],
                ["month", "月"],
                ["year", "年"],
              ] as const
            ).map(([key, label]) => (
              <Button
                key={key}
                size="sm"
                variant={period.periodType === key ? "default" : "outline"}
                onClick={() => switchPeriod(key)}
              >
                {label}
              </Button>
            ))}
            <Button size="sm" variant="outline" onClick={() => stepPeriod(-1)}>
              ◀ 上一期
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={Boolean(nextDisabled)}
              onClick={() => stepPeriod(1)}
            >
              下一期 ▶
            </Button>
            <Button
              size="sm"
              variant={period.periodType === "custom" && !isRecent7d ? "default" : "outline"}
              onClick={() => setDialog("filter")}
            >
              自定义日期 / 筛选
            </Button>
            {hasActiveFilters ? (
              <Button size="sm" variant="outline" onClick={() => router.push("/overview")}>
                重置筛选
              </Button>
            ) : null}
          </div>

          <div className="text-xs text-muted-foreground">
            统计日期：<strong>{period.effectiveStartDay}</strong> 至 <strong>{period.effectiveEndDay}</strong>
            {period.isIncomplete
              ? `（本周期至 ${period.endDay} 尚未结束，环比/同比按前 ${period.elapsedDays} 天同进度对比）`
              : ""}
          </div>
        </div>

        {activeFilterChips.length > 0 && (
          <div className="flex flex-wrap items-center gap-2 text-xs text-[#1D406B]">
            <span className="font-medium">当前筛选：</span>
            {activeFilterChips.map((chip) => (
              <button
                key={chip.key}
                type="button"
                onClick={() => router.push(buildOverviewUrl(chip.clearPatch))}
                title="点击移除该筛选项"
                className="inline-flex items-center gap-1.5 rounded-full bg-[#EAF2FF] px-2.5 py-0.5 text-xs font-medium text-[#1157A3] hover:bg-[#D9E7FF]"
              >
                <span className="max-w-[240px] truncate">{chip.label}</span>
                <span aria-hidden className="font-bold">
                  ×
                </span>
              </button>
            ))}
          </div>
        )}
      </div>

      {!config ? (
        <Notice tone="warning">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <span>
              尚未配置 App 推广基础信息（App
              名称、活动编号与默认双店官方链接）。完成配置后即可生成自研智能推广短链。
            </span>
            {isAdmin ? (
              <Button size="sm" onClick={() => setDialog("config")}>
                立即配置 App 推广
              </Button>
            ) : null}
          </div>
        </Notice>
      ) : null}

      {/* 01 · 推广访问及获客总览（固定 5 张一级指标卡 + 趋势图） */}
      <Panel
        title="01 · 推广访问及获客总览"
        description={
          config
            ? `${config.appName} · 活动 ${config.campaignCode} · 接入状态：${INTEGRATION_STATUS_LABELS[config.integrationStatus]}`
            : "不同来源按各自真实归因粒度展示，不做跨口径相除，不按点击比例分摊下载"
        }
        extra={
          <Button size="sm" variant="outline" onClick={() => setDialog("sources")}>
            查看官方来源与任务
          </Button>
        }
      >
        <div className="flex flex-col gap-5">
          <div className="grid gap-3 md:grid-cols-2 lg:grid-cols-5">
            {/* 卡 1：有效推广访问次数 */}
            <div className={KPI_CARD}>
              <div>
                <p className="text-xs font-medium text-[#52627B]">有效推广访问次数</p>
                <p className="mt-1 text-2xl font-bold tabular-nums text-[#17233D]">
                  {zone1.validVisits.current}
                </p>
                <span className="inline-block rounded bg-white px-1.5 py-0.5 text-[11px] text-[#1157A3]">
                  自研第一方主源
                </span>
              </div>
              <div className="flex flex-col gap-0.5 text-[11px] text-[#52627B]">
                <p>
                  {formatComparisonText(
                    "环比",
                    zone1.validVisits.prevComparable,
                    zone1.validVisits.prev,
                    zone1.validVisits.prevDeltaPct,
                    zone1.validVisits.prevReason,
                  )}
                </p>
                {period.periodType !== "year" ? (
                  <p>
                    {formatComparisonText(
                      "同比",
                      zone1.validVisits.yoyComparable,
                      zone1.validVisits.yoy,
                      zone1.validVisits.yoyDeltaPct,
                      zone1.validVisits.yoyReason,
                    )}
                  </p>
                ) : null}
                <p className="text-muted-foreground">
                  已排除测试/机器人 {zone1.validVisits.excludedCount} 次
                  {zone1.validVisits.landingArrivals > 0
                    ? ` · 落地页到达 ${zone1.validVisits.landingArrivals}`
                    : ""}
                </p>
              </div>
            </div>

            {/* 卡 2：iOS 官方归因首次下载 */}
            <div className={KPI_CARD}>
              <div>
                <p className="text-xs font-medium text-[#52627B]">iOS 官方归因首次下载</p>
                <p className="mt-1 text-2xl font-bold tabular-nums text-[#17233D]">{iosDisplay.main}</p>
                <span className="inline-block rounded bg-white px-1.5 py-0.5 text-[11px] text-[#1157A3]">
                  {iosDisplay.badge} · {zone1.iosInstalls.scopeLabel}
                </span>
              </div>
              <div className="flex flex-col gap-0.5 text-[11px] text-[#52627B]">
                {zone1.iosInstalls.windowLabel ? <p>窗口：{zone1.iosInstalls.windowLabel}</p> : null}
                <p className="text-muted-foreground">{zone1.iosInstalls.note}</p>
              </div>
            </div>

            {/* 卡 3：Android 官方实际获客 */}
            <div className={KPI_CARD}>
              <div>
                <p className="text-xs font-medium text-[#52627B]">Android 官方实际获客</p>
                <p className="mt-1 text-2xl font-bold tabular-nums text-[#17233D]">{androidDisplay.main}</p>
                <span className="inline-block rounded bg-white px-1.5 py-0.5 text-[11px] text-[#1157A3]">
                  {androidDisplay.badge} · {zone1.androidAcquisitions.scopeLabel}
                </span>
              </div>
              <div className="flex flex-col gap-0.5 text-[11px] text-[#52627B]">
                {zone1.androidAcquisitions.installClicks !== null ? (
                  <p>安装按钮点击：{zone1.androidAcquisitions.installClicks}（辅助单列）</p>
                ) : null}
                <p className="text-muted-foreground">{zone1.androidAcquisitions.note}</p>
              </div>
            </div>

            {/* 卡 4：App 内首次成功保存 */}
            <div className={KPI_CARD}>
              <div>
                <p className="text-xs font-medium text-[#52627B]">App 内首次成功保存</p>
                <p className="mt-1 text-2xl font-bold tabular-nums text-[#17233D]">{savesDisplay.main}</p>
                <span className="inline-block rounded bg-white px-1.5 py-0.5 text-[11px] text-[#1157A3]">
                  {savesDisplay.badge} · {zone1.firstSuccessfulSaves.scopeLabel}
                </span>
              </div>
              <div className="flex flex-col gap-0.5 text-[11px] text-[#52627B]">
                {zone1.firstSuccessfulSaves.firstOpens !== null ? (
                  <p>首次打开：{zone1.firstSuccessfulSaves.firstOpens}</p>
                ) : null}
                <p className="text-muted-foreground">{zone1.firstSuccessfulSaves.note}</p>
              </div>
            </div>

            {/* 卡 5：Meta 广告花费（按币种分列） */}
            <div className={KPI_CARD}>
              <div>
                <p className="text-xs font-medium text-[#52627B]">Meta 广告花费</p>
                {zone1.metaAdsSpend.items.length > 0 ? (
                  <div className="mt-1 flex flex-col gap-0.5">
                    {zone1.metaAdsSpend.items.map((item) => (
                      <p key={item.currency} className="text-lg font-bold tabular-nums text-[#17233D]">
                        {item.currency} {item.spend.toFixed(2)}
                      </p>
                    ))}
                  </div>
                ) : (
                  <p className="mt-1 text-2xl font-bold text-[#17233D]">—</p>
                )}
                <span className="inline-block rounded bg-white px-1.5 py-0.5 text-[11px] text-[#1157A3]">
                  {zone1.metaAdsSpend.status === "verified"
                    ? "已核验（按币种分列）"
                    : zone1.metaAdsSpend.status === "not_attributable"
                      ? "筛选维度不可归因"
                      : "未接入 / 无数据"}
                </span>
              </div>
              <div className="flex flex-col gap-0.5 text-[11px] text-[#52627B]">
                {zone1.metaAdsSpend.items.map((item) => (
                  <p key={`${item.currency}-sub`}>
                    {item.currency}：展示 {item.impressions} / 点击 {item.linkClicks}
                    {item.ctrPct !== null ? ` / CTR ${item.ctrPct}%` : ""}
                  </p>
                ))}
                <p className="text-muted-foreground">{zone1.metaAdsSpend.note}</p>
              </div>
            </div>
          </div>

          {/* 有效访问趋势（原型 271-2：单行水平柱状图 + 本期/上期同进度对比） */}
          <div className="rounded-xl border border-[#DCE6F5] bg-white p-4 sm:p-5">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <h3 className="text-sm font-bold text-[#17233D]">有效访问趋势</h3>
                <p className="mt-0.5 text-xs text-[#52627B]">{trendSubtitle}</p>
              </div>
              <div className="flex flex-wrap items-center gap-4 text-xs text-[#334155]">
                <span className="inline-flex items-center gap-1.5">
                  <span className="inline-block h-2.5 w-2.5 rounded-[2px] bg-[#0D63DC]" />
                  <span>本期（{zone1.validVisits.current} 次）</span>
                </span>
                {hasPrevTrendSeries ? (
                  <span className="inline-flex items-center gap-1.5 text-[#52627B]">
                    <span className="inline-block h-2.5 w-2.5 rounded-[2px] bg-[#0D63DC]/25" />
                    <span>上期同进度（{zone1.validVisits.prev ?? 0} 次）</span>
                  </span>
                ) : null}
              </div>
            </div>

            {displayTrend.length === 1 && displayTrend[0] ? (
              (() => {
                const single = displayTrend[0];
                const curVal = single.validVisits ?? 0;
                const prevVal = single.prevValidVisits;
                const singleMax = Math.max(1, curVal, prevVal ?? 0);
                const curWidthPct = curVal > 0 ? Math.max(4, Math.round((curVal / singleMax) * 100)) : 0;
                const prevWidthPct =
                  prevVal !== null && prevVal > 0 ? Math.max(4, Math.round((prevVal / singleMax) * 100)) : 0;
                return (
                  <div className="mt-4 flex flex-col gap-3 rounded-lg border border-[#E5ECF6] bg-[#F8FAFF] p-4">
                    <div className="flex flex-col gap-1.5">
                      <div className="flex items-center justify-between text-xs">
                        <span className="font-medium text-[#17233D]">当日（{single.rangeLabel}）</span>
                        <span className="font-mono font-bold tabular-nums text-[#17233D]">{curVal} 次</span>
                      </div>
                      <div className="h-3 w-full overflow-hidden rounded-full bg-[#E6EEF8]">
                        <div
                          className="h-full rounded-full bg-[#0D63DC] transition-all"
                          style={{ width: `${curWidthPct}%` }}
                        />
                      </div>
                    </div>
                    {prevVal !== null ? (
                      <div className="flex flex-col gap-1.5">
                        <div className="flex items-center justify-between text-xs text-[#52627B]">
                          <span>前一日（{single.prevRangeLabel ?? "上一期"}）</span>
                          <span className="font-mono tabular-nums">{prevVal} 次</span>
                        </div>
                        <div className="h-3 w-full overflow-hidden rounded-full bg-[#E6EEF8]">
                          <div
                            className="h-full rounded-full bg-[#0D63DC]/30 transition-all"
                            style={{ width: `${prevWidthPct}%` }}
                          />
                        </div>
                      </div>
                    ) : null}
                  </div>
                );
              })()
            ) : (
              <div className="mt-4">
                <div className="flex items-stretch gap-2">
                  {/* Y 轴参考刻度 */}
                  <div className="flex h-40 w-8 shrink-0 flex-col justify-between pb-0.5 text-right font-mono text-[10px] tabular-nums text-[#64748B]">
                    <span>{peakTrendVisits > 0 ? trendScaleMax : "—"}</span>
                    <span>{trendMidTick ?? ""}</span>
                    <span>0</span>
                  </div>

                  {/* 单行等分趋势柱形图区 */}
                  <div className="relative flex h-40 flex-1 items-end border-b border-[#DCE5F0]">
                    <div className="pointer-events-none absolute inset-x-0 top-0 border-t border-dashed border-[#EDF2F9]" />
                    <div className="pointer-events-none absolute inset-x-0 top-1/2 border-t border-dashed border-[#EDF2F9]" />

                    {peakTrendVisits === 0 ? (
                      <div className="pointer-events-none absolute inset-x-3 top-4 flex justify-center">
                        <p className="rounded-full border border-[#DCE6F5] bg-[#F8FAFF] px-3.5 py-1 text-center text-xs text-[#52627B]">
                          所选周期暂无有效推广点击 · 复制带 ?src=
                          的专属短链并产生真实访问后，将在此按期展示趋势对比
                        </p>
                      </div>
                    ) : null}

                    <div className="relative z-10 flex h-full w-full items-end gap-1 px-1 sm:gap-2.5 sm:px-2">
                      {displayTrend.map((b) => {
                        const count = b.validVisits;
                        const prevCount = b.prevValidVisits;
                        const curHeightPx =
                          count !== null && count > 0
                            ? Math.max(4, Math.round((count / trendScaleMax) * TREND_MAX_BAR_PX))
                            : 2;
                        const prevHeightPx =
                          prevCount !== null && prevCount > 0
                            ? Math.max(4, Math.round((prevCount / trendScaleMax) * TREND_MAX_BAR_PX))
                            : 2;
                        const dense = displayTrend.length > 16;
                        const tooltipText = b.future
                          ? `${b.rangeLabel}：尚未到来`
                          : prevCount !== null
                            ? `${b.rangeLabel}：本期 ${count ?? 0} 次 / 上期（${b.prevRangeLabel ?? "对齐日"}）${prevCount} 次`
                            : `${b.rangeLabel}：${count ?? 0} 次有效访问`;

                        return (
                          <div
                            key={b.key}
                            className="group flex h-full min-w-0 flex-1 flex-col items-center justify-end rounded-t transition-colors hover:bg-[#F5F9FF]/80"
                            title={tooltipText}
                          >
                            {b.future ? (
                              <span className="mb-1.5 font-mono text-[11px] text-[#94A3B8]">—</span>
                            ) : (
                              <>
                                <span
                                  className={`mb-1 font-mono text-[10px] tabular-nums sm:text-[11px] ${
                                    (count ?? 0) > 0
                                      ? "font-semibold text-[#17233D]"
                                      : dense
                                        ? "text-[#94A3B8] opacity-0 transition-opacity group-hover:opacity-100"
                                        : "text-[#94A3B8]"
                                  }`}
                                >
                                  {count ?? 0}
                                </span>
                                <div className="flex w-full items-end justify-center gap-0.5 sm:gap-1">
                                  {hasPrevTrendSeries && prevCount !== null ? (
                                    <div
                                      className={`w-full max-w-[24px] rounded-t-[3px] transition-all ${
                                        prevCount > 0 ? "bg-[#0D63DC]/25" : "bg-[#E2E8F0]"
                                      }`}
                                      style={{ height: `${prevHeightPx}px` }}
                                    />
                                  ) : null}
                                  <div
                                    className={`w-full ${
                                      hasPrevTrendSeries ? "max-w-[24px]" : "max-w-[36px]"
                                    } rounded-t-[3px] transition-all ${
                                      (count ?? 0) > 0 ? "bg-[#0D63DC]" : "bg-[#CBD5E1]"
                                    }`}
                                    style={{ height: `${curHeightPx}px` }}
                                  />
                                </div>
                              </>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  </div>
                </div>

                {/* X 轴日期刻度 */}
                <div className="ml-10 mt-2 flex gap-1 px-1 sm:gap-2.5 sm:px-2">
                  {displayTrend.map((b, idx) => {
                    const hideOnCompact =
                      displayTrend.length > 20 && idx % 2 !== 0 && idx !== displayTrend.length - 1;
                    return (
                      <div key={`${b.key}-label`} className="min-w-0 flex-1 text-center">
                        <span
                          className={`block truncate font-mono text-[10px] tabular-nums sm:text-[11px] ${
                            b.future ? "text-[#94A3B8]" : "text-[#52627B]"
                          } ${hideOnCompact ? "hidden xl:block" : ""}`}
                        >
                          {b.axisLabel}
                        </span>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
        </div>
      </Panel>

      {/* 02 · 社交媒体推广效果排名（全平台含无原生 API 平台与自定义平台；未识别渠道 > 0 时单列异常行） */}
      <Panel
        title="02 · 社交媒体推广效果排名"
        description="基于自研推广短链 ?src= 渠道尾缀统一归属，覆盖全部预置及自定义推广平台；未验证渠道级商店活动时不按点击分摊下载量。"
        extra={
          <div className="flex flex-wrap gap-1.5">
            {(
              [
                ["visits", "按有效访问"],
                ["ios_installs", "按 iOS 首次下载"],
                ["android_acquisitions", "按 Android 获客"],
              ] as const
            ).map(([k, label]) => (
              <Button
                key={k}
                size="sm"
                variant={filters.sortBy === k ? "default" : "outline"}
                onClick={() => router.push(buildOverviewUrl({ sortBy: k }))}
              >
                {label}
              </Button>
            ))}
          </div>
        }
      >
        <DataTable
          head={[
            "排名 / 平台",
            "有效推广访问",
            "设备分布 (iOS / Android / 其他)",
            "iOS 首次下载",
            "Android 实际获客",
            "已发任务",
            "可比转化率",
          ]}
          columns={["fill", "content", "content", "content", "content", "content", "content"]}
          empty={zone2.platforms.length === 0 ? "当前筛选下暂无推广平台记录" : undefined}
        >
          {zone2.platforms.map((row, index) => (
            <tr key={row.sourceCode}>
              <td className={cellClassName()}>
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-mono text-xs text-muted-foreground">#{index + 1}</span>
                  <button
                    type="button"
                    className="font-medium text-[#095DC2] hover:underline"
                    onClick={() =>
                      router.push(
                        buildOverviewUrl({
                          platform: filters.platform === row.sourceCode ? null : row.sourceCode,
                        }),
                      )
                    }
                  >
                    {row.displayName}
                  </button>
                  <code className="text-[11px] text-muted-foreground">?src={row.sourceCode}</code>
                  {!row.isBuiltin ? <StatusPill tone="info">自定义</StatusPill> : null}
                  {!row.enabled ? <StatusPill tone="neutral">已停用</StatusPill> : null}
                </div>
              </td>
              <td className={cellClassName("whitespace-nowrap font-bold tabular-nums")}>
                {row.validVisits}{" "}
                <span className="font-normal text-xs text-muted-foreground">({row.visitSharePct}%)</span>
              </td>
              <td className={cellClassName("whitespace-nowrap font-mono text-xs tabular-nums")}>
                {row.iosVisits} / {row.androidVisits} / {row.otherVisits}
              </td>
              <td className={cellClassName("whitespace-nowrap text-xs")}>
                {row.iosInstalls !== null ? (
                  <span className="font-bold tabular-nums">{row.iosInstalls}</span>
                ) : (
                  <span className="text-muted-foreground">—（{row.iosScopeLabel}）</span>
                )}
              </td>
              <td className={cellClassName("whitespace-nowrap text-xs")}>
                {row.androidAcquisitions !== null ? (
                  <span className="font-bold tabular-nums">{row.androidAcquisitions}</span>
                ) : (
                  <span className="text-muted-foreground">—（{row.androidScopeLabel}）</span>
                )}
              </td>
              <td className={cellClassName("whitespace-nowrap tabular-nums text-xs")}>
                {row.publishedTaskCount}
              </td>
              <td className={cellClassName("whitespace-nowrap text-xs text-muted-foreground")}>—</td>
            </tr>
          ))}
          {zone2.unrecognized ? (
            <tr className="bg-[#FFF8EB]">
              <td className={cellClassName()}>
                <div className="flex flex-wrap items-center gap-2">
                  <StatusPill tone="danger">异常单列</StatusPill>
                  <button
                    type="button"
                    className="font-medium text-[#9A3412] hover:underline"
                    onClick={() =>
                      router.push(
                        buildOverviewUrl({
                          sourceDetection:
                            filters.sourceDetection === "unrecognized" ? "all" : "unrecognized",
                        }),
                      )
                    }
                  >
                    未识别渠道（缺失 src {zone2.unrecognized.missingSrcVisits} / 无效 src{" "}
                    {zone2.unrecognized.invalidSrcVisits}）
                  </button>
                </div>
              </td>
              <td className={cellClassName("whitespace-nowrap font-bold tabular-nums text-[#9A3412]")}>
                {zone2.unrecognized.validVisits}
              </td>
              <td className={cellClassName("whitespace-nowrap font-mono text-xs tabular-nums")}>
                {zone2.unrecognized.iosVisits} / {zone2.unrecognized.androidVisits} /{" "}
                {zone2.unrecognized.otherVisits}
              </td>
              <td className={cellClassName("whitespace-nowrap text-xs text-muted-foreground")}>—</td>
              <td className={cellClassName("whitespace-nowrap text-xs text-muted-foreground")}>—</td>
              <td className={cellClassName("whitespace-nowrap text-xs text-muted-foreground")}>—</td>
              <td className={cellClassName("whitespace-nowrap text-xs text-muted-foreground")}>—</td>
            </tr>
          ) : null}
        </DataTable>
      </Panel>

      {/* 03 · 视频 / 图文推广效果排名（按内容 + 唯一主链接跨平台汇总，支持展开各平台明细） */}
      <Panel
        title="03 · 视频 / 图文推广效果排名"
        description="按稳定内容与唯一主链接（tracking_id）聚合全平台访问与内容级官方下载；点击展开可查看各分发平台的访问与回执任务。"
        extra={
          <div className="flex flex-wrap gap-1.5">
            {(
              [
                ["visits", "按有效访问"],
                ["platforms", "按覆盖平台数"],
                ["instances", "按已发实例数"],
              ] as const
            ).map(([k, label]) => (
              <Button
                key={k}
                size="sm"
                variant={filters.videoSortBy === k ? "default" : "outline"}
                onClick={() => router.push(buildOverviewUrl({ videoSortBy: k }))}
              >
                {label}
              </Button>
            ))}
          </div>
        }
      >
        <DataTable
          head={[
            "内容 / 唯一主链接",
            "跨平台有效访问",
            "覆盖平台 / 已发实例",
            "iOS 首次下载",
            "Android 实际获客",
            "操作",
          ]}
          columns={["fill", "content", "content", "content", "content", "content"]}
          empty={zone3.length === 0 ? "当前还没有绑定 App 推广主链接的内容" : undefined}
        >
          {zone3.map((item) => {
            const expanded = expandedContentId === item.contentId;
            return (
              <Fragment key={item.contentId}>
                <tr>
                  <td className={cellClassName()}>
                    <div className="font-medium text-[#17233D]">
                      {item.contentCode} · {item.title}
                    </div>
                    <div className="mt-0.5 text-xs text-muted-foreground">
                      {item.promotionCode ?? item.trackingId}（{item.trackingId} · 配置 v{item.configVersion}
                      ）· {PROMOTION_MODE_LABELS[item.mode]} ·{" "}
                      {IOS_FALLBACK_MODE_LABELS[item.iosFallbackMode]}
                    </div>
                  </td>
                  <td className={cellClassName("whitespace-nowrap font-bold tabular-nums")}>
                    {item.validVisits}
                  </td>
                  <td className={cellClassName("whitespace-nowrap text-xs tabular-nums")}>
                    {item.platformCount} 个平台 / {item.publishedInstanceCount} 条已发
                  </td>
                  <td className={cellClassName("whitespace-nowrap text-xs")}>
                    {item.iosInstalls !== null ? (
                      <span className="font-bold tabular-nums">{item.iosInstalls}</span>
                    ) : (
                      <span className="text-muted-foreground">—（{item.iosScopeLabel}）</span>
                    )}
                  </td>
                  <td className={cellClassName("whitespace-nowrap text-xs")}>
                    {item.androidAcquisitions !== null ? (
                      <span className="font-bold tabular-nums">{item.androidAcquisitions}</span>
                    ) : (
                      <span className="text-muted-foreground">—（{item.androidScopeLabel}）</span>
                    )}
                  </td>
                  <td className={cellClassName("whitespace-nowrap")}>
                    <div className="flex gap-2">
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => setExpandedContentId(expanded ? null : item.contentId)}
                      >
                        {expanded ? "收起平台明细" : "展开平台明细"}
                      </Button>
                      <Button
                        size="sm"
                        variant="outline"
                        render={<Link href={`/contents/${item.contentId}`} />}
                        nativeButton={false}
                      >
                        查看内容
                      </Button>
                    </div>
                  </td>
                </tr>
                {expanded ? (
                  <tr className="bg-[#F8FAFF]">
                    <td colSpan={6} className="px-4 py-3">
                      {item.platforms.length === 0 ? (
                        <p className="text-xs text-muted-foreground">
                          该内容在当前周期内暂无分平台访问或发布任务。
                        </p>
                      ) : (
                        <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                          {item.platforms.map((pf) => (
                            <div
                              key={pf.sourceCode}
                              className="rounded-lg border border-[#DCE6F5] bg-white p-3 text-xs"
                            >
                              <div className="flex items-center justify-between font-bold text-[#17233D]">
                                <span>{pf.displayName}</span>
                                <span>有效访问 {pf.validVisits} 次</span>
                              </div>
                              <p className="mt-1 text-muted-foreground">
                                设备 OS：iOS {pf.iosVisits} · Android {pf.androidVisits} · 其他{" "}
                                {pf.otherVisits}
                              </p>
                              {pf.tasks.length > 0 ? (
                                <div className="mt-1.5 flex flex-wrap gap-2">
                                  {pf.tasks.map((t) => (
                                    <Link
                                      key={t.taskId}
                                      href={taskHref(t.taskId)}
                                      className="text-[#095DC2] hover:underline"
                                    >
                                      {t.taskCode}（
                                      {t.status in TASK_STATUS_LABELS
                                        ? TASK_STATUS_LABELS[t.status as TaskStatus]
                                        : t.status}
                                      ）
                                    </Link>
                                  ))}
                                </div>
                              ) : (
                                <p className="mt-1 text-muted-foreground">仅链接分发（无关联发布任务）</p>
                              )}
                            </div>
                          ))}
                        </div>
                      )}
                    </td>
                  </tr>
                ) : null}
              </Fragment>
            );
          })}
        </DataTable>
      </Panel>

      {/* 04 · 访问设备系统分布（原始访问设备 OS 与目标商店分流分开记录） */}
      <Panel
        title="04 · 访问设备系统分布"
        description="按访客原始 User-Agent 统计 iOS、Android 与其他/未知设备占比；桌面或未知设备在双店选择页手动选店时保留原始设备 OS，单独记录目标商店分流。"
      >
        <div className="grid gap-4 md:grid-cols-2">
          <div className="flex flex-col gap-3">
            {(
              [
                ["iOS 设备", zone4.ios.count, zone4.ios.pct, "bg-[#17233D]"],
                ["Android 设备", zone4.android.count, zone4.android.pct, "bg-[#0F7B49]"],
                ["其他 / 未知设备", zone4.other.count, zone4.other.pct, "bg-[#64748B]"],
              ] as const
            ).map(([label, count, pctVal, barClass]) => (
              <div key={label} className="flex flex-col gap-1">
                <div className="flex items-center justify-between text-sm">
                  <span className="font-medium text-[#17233D]">{label}</span>
                  <span className="font-mono text-xs tabular-nums">
                    {count} 次（{pctVal}%）
                  </span>
                </div>
                <div className="h-2.5 w-full overflow-hidden rounded-full bg-[#EAF0F8]">
                  <div className={`h-full rounded-full ${barClass}`} style={{ width: `${pctVal}%` }} />
                </div>
              </div>
            ))}
          </div>

          <div className="flex flex-col justify-between rounded-xl bg-[#F6FAFF] p-4 text-sm">
            <div>
              <p className="font-bold text-[#17233D]">实际目标端分流去向</p>
              <ul className="mt-2 flex flex-col gap-1.5 text-xs text-[#334155]">
                <li>· 前往 App Store（含直跳与双店页选店）：{zone4.targetStoreJumps.ios} 次</li>
                <li>· 前往 Google Play（含直跳与双店页选店）：{zone4.targetStoreJumps.android} 次</li>
                <li>· 停留在首方双店选择页（尚未点击商店）：{zone4.targetStoreJumps.dualStorePage} 次</li>
              </ul>
            </div>
            <p className="mt-3 text-xs text-muted-foreground">
              周期内有效访问总计 {zone4.totalValidVisits} 次。原始设备 OS
              与目标商店分流严格解耦，避免桌面试看或跨端选店污染设备分布。
            </p>
          </div>
        </div>
      </Panel>

      <p className="text-[13px] font-bold text-[#17233D]">
        以下经营管理与跨项目看板按 PRD P1/P2 规划开放 · 不计入本次 P0 范围
      </p>

      {dialog === "filter" ? (
        <OverviewFilterDialog
          onOpenChange={closeDialog}
          overview={overview}
          platforms={platforms}
          today={today}
          brandName={brandName}
        />
      ) : null}
      {dialog === "sources" ? (
        <OverviewSourcesDialog onOpenChange={closeDialog} overview={overview} registrants={registrants} />
      ) : null}
      {dialog === "clicks" ? (
        <ClickLogDialog
          onOpenChange={closeDialog}
          heading={`活动 ${config?.campaignCode ?? "—"} 下的访问与商店跳转记录`}
          entryLabel="活动下全部智能主链接与入口编号"
          campaignCode={config?.campaignCode ?? "—"}
          postUrl={null}
          events={events}
        />
      ) : null}
      {dialog === "sync" ? (
        <SyncStatusDialog
          onOpenChange={closeDialog}
          overview={overview}
          onOpenCsvImport={() => setDialog("csv")}
        />
      ) : null}
      {dialog === "csv" ? (
        <CsvReportImportDialog
          onOpenChange={closeDialog}
          config={
            config
              ? { appId: config.appId, appName: config.appName, campaignCode: config.campaignCode }
              : null
          }
          today={today}
          onImported={() => router.refresh()}
        />
      ) : null}
      {dialog === "platforms" ? (
        <PlatformDictionaryDialog
          onOpenChange={closeDialog}
          platforms={platforms}
          onChanged={() => router.refresh()}
        />
      ) : null}
      {dialog === "config" ? (
        <PromotionConfigDialog
          onOpenChange={closeDialog}
          config={config}
          entryCode={null}
          isAdmin={isAdmin}
          onSaved={() => router.refresh()}
        />
      ) : null}
    </div>
  );
}
