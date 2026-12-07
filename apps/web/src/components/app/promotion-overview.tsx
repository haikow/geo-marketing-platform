"use client";

// 运营总览（交互原型 271-2）：P0 只看 App 推广效果——当前活动在某一个上海自然日的过程指标，加上活动级的官方结果。
// P1/P2 的经营管理页签不在这次范围内：先占着位置，点不了。

import type { PromotionEventView, PromotionOverviewView, StoreReportView } from "@geo-platform/core";
import {
  INTEGRATION_STATUS_LABELS,
  STORE_REPORT_STATUS_LABELS,
  type StorePlatform,
} from "@geo-platform/shared";
import { useState } from "react";
import { Notice } from "@/components/app/notice";
import { PageHeader } from "@/components/app/page-header";
import { Panel } from "@/components/app/panel";
import {
  ClickLogDialog,
  OverviewFilterDialog,
  OverviewSourcesDialog,
} from "@/components/app/promotion-log-dialogs";
import { Button } from "@/components/ui/button";
import { INSTALL_LABELS, metricText, shortDay } from "@/lib/promotion";

const PLATFORMS = ["ios", "android"] as const;

/** 浅蓝底的指标卡片。 */
const CARD = "rounded-lg bg-[#F2F7FF] p-4";

/** 一端官方结果的窗口；还没登记或没回传时不编造日期。 */
function officialWindow(report: StoreReportView | null): string {
  if (!report) return "未登记";
  if (report.status === "pending") return "待回传";
  return `${report.window.start} ${report.window.timezone}`;
}

interface PromotionOverviewProps {
  overview: PromotionOverviewView;
  /** 地址栏里选定的上海自然日；没选就是 null（看今天） */
  day: string | null;
  today: string;
  brandName: string | null;
  /** 当前活动下全部入口的跳转与到达记录 */
  events: PromotionEventView[];
  /** 官方结果的登记人姓名；查不到时为空 */
  registrants: Record<StorePlatform, string | null>;
}

export function PromotionOverview({
  overview,
  day,
  today,
  brandName,
  events,
  registrants,
}: PromotionOverviewProps) {
  const [dialog, setDialog] = useState<"filter" | "sources" | "clicks" | null>(null);
  const { config, reports, window } = overview;

  const closeDialog = (next: boolean) => {
    if (!next) setDialog(null);
  };

  const registered = PLATFORMS.map((platform) => reports[platform]).filter(
    (report): report is StoreReportView => report !== null && report.status !== "pending",
  );
  const lastUpdated = registered
    .map((report) => report.createdAt.getTime())
    .reduce((latest, time) => Math.max(latest, time), 0);

  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        title="运营总览"
        description="P0 统一查看 App 推广过程与官方下载结果；下方经营管理按 P1/P2 开放。"
      >
        <Button variant="outline" onClick={() => setDialog("filter")}>
          筛选推广数据
        </Button>
        {/* P1 的范围：先占位，点不了，原因写在悬停提示里。 */}
        <span title="P1 开放">
          <Button disabled>营销目标（P1）</Button>
        </span>
      </PageHeader>

      <div className="flex h-12 items-center gap-1 overflow-x-auto rounded-lg border border-border bg-card px-2">
        <span
          aria-current="page"
          className="flex h-full shrink-0 items-center border-b-2 border-primary px-3 text-sm font-bold text-primary"
        >
          App 推广效果（P0）
        </span>
        {(["公司资源与目标（P1）", "项目经营（P1+）"] as const).map((label) => (
          <span key={label} title="P1 开放" className="flex h-full shrink-0 items-center">
            <button type="button" disabled className="h-full cursor-not-allowed px-3 text-sm text-[#52627B]">
              {label}
            </button>
          </span>
        ))}
      </div>

      <Panel
        title="App 推广效果 · P0"
        description={
          config
            ? `${config.appName} · ${INTEGRATION_STATUS_LABELS[config.integrationStatus]} · ${config.campaignCode} · ${shortDay(window.day)}（上海时间）`
            : "还没有配置 App 推广的接入信息"
        }
      >
        {config ? (
          <div className="flex flex-col gap-4">
            <section className={CARD}>
              <h3 className="text-base font-bold text-[#1A2940]">推广过程指标</h3>
              <p className="mt-2">
                推广入口访问 {overview.entryVisits} 次　｜　页面实际到达 {overview.arrivals} 次
              </p>
              <p>
                App Store 有效跳转 {overview.storeClicks.ios} 次　｜　Google Play 有效跳转{" "}
                {overview.storeClicks.android} 次
              </p>
              <p className="text-[13px] text-muted-foreground">
                去重后的到达会话 {overview.uniqueSessions} 次；同一按钮动作重试只计一次。
              </p>
            </section>

            <div className="grid gap-4 md:grid-cols-2">
              {PLATFORMS.map((platform) => {
                const report = reports[platform];
                return (
                  <section key={platform} className={CARD}>
                    <h3 className="text-base font-bold text-[#1A2940]">
                      {platform === "ios" ? "iOS · App Store" : "Android · Google Play"}
                    </h3>
                    <p className="mt-2 text-[17px] font-bold text-[#1A2940]">
                      {report?.installs == null ? "—" : metricText(report.installs, report)}
                    </p>
                    <p>{INSTALL_LABELS[platform]}（官方活动级）</p>
                    <p>
                      {platform === "ios" ? "官方商店访问" : "商店访问"}：
                      {metricText(report?.storeVisits ?? null, report)}
                      {platform === "android"
                        ? `；点击安装：${metricText(report?.installClicks ?? null, report)}（辅助）`
                        : ""}
                    </p>
                    <p>状态：{report ? STORE_REPORT_STATUS_LABELS[report.status] : "未登记"}</p>
                  </section>
                );
              })}
            </div>

            <section className={CARD}>
              <h3 className="text-base font-bold text-[#1A2940]">来源与覆盖状态</h3>
              <p className="mt-2">
                推广过程：{shortDay(window.day)} 上海时间；官方结果：iOS {officialWindow(reports.ios)}
                、Android {officialWindow(reports.android)}，保留原指标单位与筛选。
              </p>
              <p>
                更新：
                {lastUpdated > 0
                  ? new Intl.DateTimeFormat("zh-CN", {
                      timeZone: "Asia/Shanghai",
                      dateStyle: "medium",
                    }).format(lastUpdated)
                  : "暂无"}
                。不同来源窗口不可直接相除；App 整体结果与推广可归因结果分开。
              </p>
            </section>

            <div className="flex flex-wrap gap-3">
              <Button onClick={() => setDialog("sources")}>查看活动及官方来源</Button>
              <Button onClick={() => setDialog("clicks")}>查看平台跳转记录</Button>
            </div>

            <p className="text-[13px] leading-relaxed text-muted-foreground">
              {overview.tasks.length > 0
                ? `同一活动被 ${overview.tasks.map((task) => task.code).join(" / ")} 引用，只汇总一份官方结果；不会把活动量计入每条帖子。`
                : "这个活动还没有引用它的发布任务；官方结果登记后在这里汇总。"}
              <br />
              仅查看已授权 App/活动；任务、报表原件另行校验权限。缺数、样本不足、真实零分开。
            </p>
          </div>
        ) : (
          <Notice tone="warning">
            还没有配置 App 推广的接入信息，暂时没有推广数据。请管理员先用运维命令 app-promotion-set
            完成接入配置。
          </Notice>
        )}
      </Panel>

      <p className="text-[13px] font-bold text-[#17233D]">
        以下为 P1/P2 经营管理功能 · 不计入本次 P0 App 推广范围
      </p>

      {dialog === "filter" ? (
        <OverviewFilterDialog
          onOpenChange={closeDialog}
          config={config ? { appName: config.appName, campaignCode: config.campaignCode } : null}
          day={day}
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
          heading={`活动 ${config?.campaignCode ?? ""} 下全部入口的跳转记录`}
          entryLabel="活动下各个入口自己的编号"
          campaignCode={config?.campaignCode ?? "—"}
          postUrl={null}
          events={events}
        />
      ) : null}
    </div>
  );
}
