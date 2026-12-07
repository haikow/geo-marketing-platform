"use client";

// App 推广的三个查看类弹窗：平台跳转记录（交互原型 393-12）、活动及官方来源、总览的日期筛选（411-30）。
// 前两个只读，数据由页面从服务端带来；筛选改地址栏，回到总览后条件还在。

import type { PromotionEventView, PromotionOverviewView, StoreReportView } from "@geo-platform/core";
import {
  INTEGRATION_STATUS_LABELS,
  PROMOTION_ENTRY_LABELS,
  STORE_REPORT_STATUS_LABELS,
  type StorePlatform,
} from "@geo-platform/shared";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { AppDialog } from "@/components/app/app-dialog";
import { cellClassName, DataTable } from "@/components/app/data-table";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { formatDate, formatStamp } from "@/lib/format";
import { promotionHref } from "@/lib/links";
import { eventResultText, metricText, STORE_NAMES } from "@/lib/promotion";

/** 只有 http(s) 的链接才当成可以点开的原帖。 */
function isHttpUrl(value: string | null | undefined): value is string {
  return typeof value === "string" && /^https?:\/\//.test(value);
}

interface ClickLogDialogProps {
  onOpenChange: (open: boolean) => void;
  /** 第一行：PUB-1003 这条入口，或共用活动 */
  heading: string;
  /** 这份记录属于哪个推广编号；活动下全部入口的记录没有单一的编号，写一句说明 */
  entryLabel: string;
  campaignCode: string;
  /** 已登记的有效回执里的原帖；没有就是空 */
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
      className="sm:max-w-[880px]"
      titleClassName="text-[22px]"
      title="平台跳转记录、推广链接与原帖"
      footerLeft={<Button onClick={() => onOpenChange(false)}>关闭</Button>}
    >
      <p className="font-bold">{heading}</p>
      <p>
        推广编号：{entryLabel}；活动：{campaignCode}
      </p>
      <p>下载按钮 → 平台专用地址 → 保存有效跳转 → 自动转往商店活动地址</p>
      <p>到达统计：页面真实加载上报；平台跳转不等于商店打开或下载成功</p>

      <p className="font-bold">跳转与到达记录（最近 {events.length} 条，新的在前）</p>
      <DataTable
        head={["时间（上海）", "记录", "平台", "结果"]}
        columns={["content", "content", "content", "fill"]}
        empty={events.length === 0 ? "还没有跳转或到达记录" : undefined}
      >
        {events.map((event) => (
          <tr key={event.code}>
            <td className={cellClassName("whitespace-nowrap tabular-nums")}>
              {formatStamp(event.occurredAt)}
            </td>
            <td className={cellClassName("whitespace-nowrap")}>{event.code}</td>
            <td className={cellClassName("whitespace-nowrap")}>
              {event.platform ? STORE_NAMES[event.platform] : "—"}
            </td>
            <td className={cellClassName()}>{eventResultText(event)}</td>
          </tr>
        ))}
      </DataTable>
      <p>同一动作只计一次；独立再次点击按次数记录，唯一会话另列。</p>

      <p>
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
      <p>
        任务引用活动的官方结果，不把活动安装量重复写入每条帖子。这份记录与总览同源；共用入口只能确认到活动时，保留活动归属。
      </p>
    </AppDialog>
  );
}

interface OverviewSourcesDialogProps {
  onOpenChange: (open: boolean) => void;
  overview: PromotionOverviewView;
  /** 官方结果的登记人姓名；查不到时为空 */
  registrants: Record<StorePlatform, string | null>;
}

/** 一端官方结果的来源说明：状态、来源、窗口、更新时间和登记人。 */
function sourceLines(platform: StorePlatform, report: StoreReportView | null, registrant: string | null) {
  if (!report) {
    return [`${STORE_NAMES[platform]}：还没有登记官方结果`];
  }
  const label = platform === "ios" ? "归因首次下载" : "完成安装";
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
      className="sm:max-w-[880px]"
      titleClassName="text-[22px]"
      title="查看活动及官方来源"
      description={
        config
          ? `${config.appName} · ${config.campaignCode} · 接入状态：${INTEGRATION_STATUS_LABELS[config.integrationStatus]}`
          : "还没有配置 App 推广的接入信息"
      }
      footerLeft={<Button onClick={() => onOpenChange(false)}>关闭</Button>}
    >
      <p className="font-bold">引用这个活动的发布任务（{overview.tasks.length}）</p>
      <DataTable
        head={["任务", "入口", "推广编号", "操作"]}
        columns={["content", "content", "content", "fill"]}
        empty={overview.tasks.length === 0 ? "还没有引用这个活动的发布任务" : undefined}
      >
        {overview.tasks.map((task) => (
          <tr key={task.id}>
            <td className={cellClassName("whitespace-nowrap")}>{task.code}</td>
            <td className={cellClassName("whitespace-nowrap")}>{PROMOTION_ENTRY_LABELS[task.entryType]}</td>
            <td className={cellClassName("whitespace-nowrap")}>{task.entryCode}</td>
            <td className={cellClassName()}>
              <Button
                variant="outline"
                size="sm"
                render={<Link href={promotionHref(task.id)} />}
                nativeButton={false}
              >
                查看漏斗
              </Button>
            </td>
          </tr>
        ))}
      </DataTable>

      <p className="mt-2 font-bold">官方结果与来源</p>
      <div className="grid gap-3 sm:grid-cols-2">
        {(["ios", "android"] as const).map((platform) => (
          <div key={platform} className="rounded-lg bg-[#F2F7FF] p-4 text-sm leading-[1.6] break-words">
            {sourceLines(platform, overview.reports[platform], registrants[platform]).map((line) => (
              <p key={line}>{line}</p>
            ))}
          </div>
        ))}
      </div>
      <p>重复报告只更新有效版本，累计或重叠窗口不相加；活动级的下载量不分摊给任何一篇帖子。</p>
    </AppDialog>
  );
}

interface OverviewFilterDialogProps {
  onOpenChange: (open: boolean) => void;
  config: { appName: string; campaignCode: string } | null;
  /** 地址栏里选定的上海自然日；没选就是 null（看今天） */
  day: string | null;
  today: string;
  brandName: string | null;
}

export function OverviewFilterDialog({
  onOpenChange,
  config,
  day,
  today,
  brandName,
}: OverviewFilterDialogProps) {
  const router = useRouter();
  // 没选过日期时输入框停在今天，和总览当前看的日子一致。
  const [value, setValue] = useState(day ?? today);
  const apply = (target: string | null) => {
    onOpenChange(false);
    router.push(target ? `/overview?day=${target}` : "/overview");
  };

  return (
    <AppDialog
      open
      onOpenChange={onOpenChange}
      size="sm"
      titleClassName="text-[22px]"
      title="筛选 App 推广数据"
      footerLeft={
        <Button variant="outline" onClick={() => onOpenChange(false)}>
          取消
        </Button>
      }
      footer={
        <>
          {day ? (
            <Button variant="outline" onClick={() => apply(null)}>
              回到今天
            </Button>
          ) : null}
          <Button onClick={() => apply(value || null)} disabled={!value && !day}>
            应用筛选
          </Button>
        </>
      }
    >
      <p>
        项目：{brandName ?? "AIGUTTA"}（P0 固定）
        <br />
        App：{config?.appName ?? "未配置"}　｜　活动：{config?.campaignCode ?? "—"}
      </p>
      <div className="flex flex-col gap-1">
        <Label htmlFor="overview-day">统计日期（上海自然日）</Label>
        <Input
          id="overview-day"
          type="date"
          value={value}
          onChange={(event) => setValue(event.target.value)}
        />
      </div>
      <p className="text-muted-foreground">选好日期后回到总览，条件会保留；清空日期就是看今天。</p>
    </AppDialog>
  );
}
