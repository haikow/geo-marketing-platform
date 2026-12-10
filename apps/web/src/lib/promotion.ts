// App 推广页面共用的展示规则（交互原型 P0 · App 推广记录与双店结果）。
// 平台只记录链路上真实发生的动作；首次下载与完成安装以官方报表为准，两者不混算。
// 数据暂缺、样本不足、真实 0、无权限、取数失败分别显示，官方确认的 0 才写 0。

import type { PromotionEventView, StoreReportView } from "@geo-platform/core";
import type { StorePlatform } from "@geo-platform/shared";
import { formatDate } from "@/lib/format";

export const STORE_NAMES: Record<StorePlatform, string> = { ios: "App Store", android: "Google Play" };

/** iOS 的官方结果是活动链接带来的归因首次下载；Android 看完成安装，点击安装只是辅助。 */
export const INSTALL_LABELS: Record<StorePlatform, string> = {
  ios: "归因首次下载",
  android: "完成安装",
};

/** 漏斗和共用主页汇总都有的那部分数字：商店卡片按同一套规则展示。 */
export interface StoreFigures {
  arrivals: number;
  storeClicks: Record<StorePlatform, number>;
  reports: Record<StorePlatform, StoreReportView | null>;
}

const EVENT_LABELS: Record<PromotionEventView["kind"], string> = {
  entry_visit: "入口访问",
  landing_arrival: "落地页到达",
  store_click: "商店跳转",
  smart_visit: "智能短链访问",
};

const MISSING_REASONS: Record<StoreReportView["status"], string> = {
  verified: "官方未回传",
  pending: "待回传",
  insufficient: "样本不足",
  no_access: "未接入或无权限",
  failed: "取数失败",
};

/** 没有回传的指标显示“—”并写明原因；只有官方确认的 0 才显示 0，并注明是真实为零。 */
export function metricText(value: number | null, report: StoreReportView | null): string {
  if (value === null) return `—（${report ? MISSING_REASONS[report.status] : "未登记"}）`;
  if (value === 0 && report?.status === "verified") return "0（官方已确认，真实为零）";
  return String(value);
}

/** 分段验收里，每一端官方结果的一句话。 */
export function reportStatusText(platform: StorePlatform, report: StoreReportView | null): string {
  const name = STORE_NAMES[platform];
  if (!report) return `${name} 还没有登记官方结果`;
  switch (report.status) {
    case "verified":
      return `${name} 已核验：${INSTALL_LABELS[platform]} ${metricText(report.installs, report)}`;
    case "pending":
      return `${name} 官方尚未回传`;
    case "insufficient":
      return `${name} 样本不足，官方未达展示门槛`;
    case "no_access":
      return `${name} 未接入或没有查看权限`;
    case "failed":
      return `${name} 这次取数失败`;
  }
}

/** 官方结果里“为什么是这个数”的说明。 */
function reportReasonText(platform: StorePlatform, report: StoreReportView | null): string {
  if (!report) return "原因：官方结果还没有登记，缺的值不按 0 算。";
  switch (report.status) {
    case "verified":
      return platform === "ios"
        ? "原因：访问与下载的计量对象仍需分别核对。"
        : "原因：完成安装已核验；点击安装只是辅助，不代替安装。";
    case "pending":
      return "原因：官方尚未回传；不把暂缺记为 0，不用跳转数代替下载。";
    case "insufficient":
      return `原因：${STORE_NAMES[platform]} 这一项样本不足，官方还没达到展示门槛。`;
    case "no_access":
      return "原因：商店后台还没有接入，或者当前账号没有查看权限；请找负责人开通。";
    case "failed":
      return "原因：这次取数失败；稍后用同一份官方报告重新导入。";
  }
}

/** 官方窗口、时区与最近一次登记的时间；没登记或还没回传时写明。 */
export function reportWindowText(report: StoreReportView | null): string {
  if (!report) return "官方窗口/时区：未登记；最后成功更新时间：暂无";
  if (report.status === "pending") return "官方窗口/时区：待回传；最后成功时间：暂无";
  const window = `${report.window.start} 至 ${report.window.end} ${report.window.timezone}`;
  return `官方窗口/时区：${window}；最后成功更新时间：${formatDate(report.createdAt)}（上海时间）`;
}

export function reportEvidenceText(report: StoreReportView | null): string {
  if (!report || report.status === "pending") return "证据：暂缺";
  const parts = [report.source || "来源未填", report.evidenceUrl ?? "", report.note].filter(Boolean);
  return `证据：${parts.join(" · ") || "暂缺"}`;
}

/** 单篇帖子的商店卡片：平台自己的链路数字，加上官方结果。 */
function postStoreLines(platform: StorePlatform, figures: StoreFigures): string[] {
  const report = figures.reports[platform];
  const middle =
    platform === "ios"
      ? [
          `商店页面访问 ${metricText(report?.storeVisits ?? null, report)}`,
          `归因首次下载 ${metricText(report?.installs ?? null, report)}`,
        ]
      : [
          `商店访问 ${metricText(report?.storeVisits ?? null, report)} ｜ 点击安装 ${metricText(report?.installClicks ?? null, report)}（单列）`,
          `完成安装 ${metricText(report?.installs ?? null, report)}`,
        ];
  return [
    // 到达不区分最终去了哪家商店，所以这里是两店合计。
    `落地页到达 ${figures.arrivals}（两店合计）→ 平台商店跳转 ${figures.storeClicks[platform]} 次`,
    ...middle,
    // 平台记录的是跳转，官方报表另有窗口和口径，两者不能直接相除。
    "落地页→跳转 —；商店转化率 —",
    reportReasonText(platform, report),
    reportWindowText(report),
    reportEvidenceText(report),
  ];
}

/** 共用主页汇总的商店卡片：活动级的数字和官方结果，不分摊给任何一篇帖子。 */
function campaignStoreLines(platform: StorePlatform, figures: StoreFigures): string[] {
  const report = figures.reports[platform];
  // “待回传”只记了状态：窗口是按统计窗口暂记的，不是官方窗口，不能当成已回传的信息展示。
  const pending = report?.status === "pending";
  const result =
    platform === "ios"
      ? `归因首次下载 ${metricText(report?.installs ?? null, report)}（同一官方活动记录）`
      : `点击安装 ${metricText(report?.installClicks ?? null, report)}（辅助）；完成安装 ${metricText(report?.installs ?? null, report)}`;
  return [
    `${STORE_NAMES[platform]} 跳转 ${figures.storeClicks[platform]} 次；官方访问 ${metricText(report?.storeVisits ?? null, report)}`,
    result,
    !report
      ? "来源：暂缺；原窗口：未登记"
      : pending
        ? "来源：暂缺；窗口/更新时间：待回传"
        : `来源：${report.source || "暂缺"}；原窗口 ${report.window.start} ${report.window.timezone}`,
    !report
      ? "更新：暂无"
      : pending
        ? "最后成功时间：暂无"
        : `更新：${formatDate(report.createdAt)}；${platform === "ios" ? "单位保留官方指标定义" : "新用户筛选按报告保留"}`,
    platform === "ios"
      ? "仅活动级归属，不分摊给引用该活动的帖子"
      : "同一活动结果仅入总览一次，点击安装不代替安装",
    // 官方的用户口径和平台的次数口径不可比，不相除。
    platform === "ios" ? "商店转化率 —（计数对象/归因口径不可比）" : "商店转化率 —（口径尚不可比）",
  ];
}

export function storeLines(
  level: "post" | "campaign",
  platform: StorePlatform,
  figures: StoreFigures,
): string[] {
  return level === "post" ? postStoreLines(platform, figures) : campaignStoreLines(platform, figures);
}

/** 跳转记录里一行的结果：计入的写次数与渠道/设备明细，排除的写原因。 */
export function eventResultText(event: PromotionEventView): string {
  const label = EVENT_LABELS[event.kind];
  const extras: string[] = [];
  if (event.kind === "smart_visit") {
    extras.push(`渠道 ${event.sourceCode ?? "未识别"}`);
    if (event.os) extras.push(`设备 ${event.os}`);
    if (event.targetStore) extras.push(`目标 ${event.targetStore}`);
    if (event.referrerHost) extras.push(`Referer ${event.referrerHost}`);
    if (event.configVersion) extras.push(`v${event.configVersion}`);
  }
  const detail = extras.length > 0 ? `（${extras.join(" · ")}）` : "";
  return event.counted
    ? `${label}${detail}，计入 1 次`
    : `${label}${detail}：${event.excludeReason || "不计入统计"}`;
}

/** YYYY-MM-DD → MM/DD，和交互原型的写法一致。 */
export function shortDay(day: string): string {
  return day.slice(5);
}
