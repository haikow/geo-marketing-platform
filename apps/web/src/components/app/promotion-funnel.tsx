"use client";

// 推广漏斗（交互原型 373-3）与共用主页汇总（385-2）：一条 App 推广帖从入口访问到商店跳转的过程数字，
// 加上两端的官方结果和分段验收。跳转段看平台自己的记录，下载归因看官方报表，两者不混算、不相除。

import type { PromotionCampaignView, PromotionEventView, PromotionFunnelView } from "@geo-platform/core";
import {
  INTEGRATION_STATUS_LABELS,
  IOS_FALLBACK_MODE_LABELS,
  PROMOTION_ENTRY_LABELS,
  PROMOTION_MODE_LABELS,
  TASK_STATUS_LABELS,
} from "@geo-platform/shared";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { toast } from "sonner";
import { PageHeader } from "@/components/app/page-header";
import { Panel } from "@/components/app/panel";
import { ClickLogDialog } from "@/components/app/promotion-log-dialogs";
import { StoreReportDialog } from "@/components/app/promotion-report-dialog";
import { Button } from "@/components/ui/button";
import { promotionHref, taskHref } from "@/lib/links";
import { reportStatusText, type StoreFigures, shortDay, storeLines } from "@/lib/promotion";

const PLATFORMS = ["ios", "android"] as const;

/** 只有 http(s) 的链接才当成可以点开的原帖。 */
function isHttpUrl(value: string | null | undefined): value is string {
  return typeof value === "string" && /^https?:\/\//.test(value);
}

interface PromotionFunnelProps {
  funnel: PromotionFunnelView;
  /** 从“查看共享主页汇总”进来：同一个活动的共用主页入口 */
  campaign: PromotionCampaignView | null;
  /** 当前展示的这条入口的跳转与到达记录 */
  events: PromotionEventView[];
}

export function PromotionFunnel({ funnel, campaign, events }: PromotionFunnelProps) {
  const router = useRouter();
  const [dialog, setDialog] = useState<"report" | "clicks" | null>(null);

  // 共用主页汇总和单篇帖子的漏斗用的是同一套数字和商店卡片，只是归属层级不同。
  const campaignView = campaign !== null;
  const data = campaign ?? funnel;
  const figures: StoreFigures = data;
  const { acceptance, reports } = data;
  const config = campaignView ? campaign.config : funnel.entry.config;
  const window = campaignView ? campaign.window : funnel.window;
  const entryCode = campaignView ? campaign.entryCode : funnel.entry.code;
  // 共用主页入口的任务，自己的漏斗就是活动级的。
  const sharedTask = funnel.entry.type === "shared_home";
  const postUrl = funnel.task.receipt?.postUrl ?? null;
  const totalClicks = figures.storeClicks.ios + figures.storeClicks.android;

  const closeDialog = (next: boolean) => {
    if (!next) setDialog(null);
  };

  const description = campaignView
    ? `从 ${campaign.task.code} 查看 · 共用主页入口 ${entryCode} · 统计窗口：${window.day}（上海时间）`
    : `${funnel.task.code} · ${sharedTask ? "共用主页入口" : "独立入口"} ${entryCode} · 统计窗口：${window.day}（上海时间）`;

  const isDirectMode = !campaignView && funnel.mode === "direct";
  const acceptanceTitle = `${acceptance.jump === "verified" ? "跳转段已验收" : "跳转段待验收"} · ${
    acceptance.downloads === "verified" ? "双店商店数据已核验" : "下载归因待验"
  }`;
  const lineOf11a = isDirectMode
    ? acceptance.jump === "verified"
      ? "11A：自研智能短链有效访问 → 按设备 OS 自动 302 分流至官方商店活动地址，链路已打通。"
      : "11A：尚未出现真实智能短链有效访问与商店分流记录，暂不能验收。"
    : acceptance.jump === "verified"
      ? campaignView
        ? "11A：共用主页入口 → 落地页访问 → App Store / Google Play 跳转，链路已打通。"
        : "11A：同一真实帖 → 落地页访问 → App Store / Google Play 跳转，链路已打通。"
      : "11A：链路上还没有同时出现落地页到达和商店跳转，暂不能验收。";

  async function copyTaskDerivedLink() {
    if (!funnel.masterLink?.derivedUrl) return;
    try {
      await navigator.clipboard.writeText(funnel.masterLink.derivedUrl);
    } catch {
      // fallback ignored
    }
    toast.success("已复制本任务锁定的专属推广链接");
  }

  return (
    <div className="flex flex-col gap-4">
      <PageHeader
        title={campaignView ? "共用主页 · 推广汇总" : "发布任务详情 · 推广漏斗"}
        description={description}
      >
        <Button render={<Link href="/tasks" />} nativeButton={false}>
          返回任务列表
        </Button>
      </PageHeader>

      <Panel
        title={
          campaignView ? "渠道 / 活动汇总" : `${TASK_STATUS_LABELS[funnel.task.status]} · ${funnel.task.code}`
        }
        extra={
          <span className="text-sm text-muted-foreground">
            统计窗口：{shortDay(window.day)} 00:00—24:00（上海时间）
          </span>
        }
      >
        <div className="flex flex-col gap-2">
          {campaignView || sharedTask ? (
            <>
              <p>
                共用活动 {config.campaignCode}
                {campaignView
                  ? `：${campaign.tasks.length} 条任务引用同一入口与官方结果；活动只保存、汇总一次。`
                  : "：多条任务引用同一入口与官方结果；活动只保存、汇总一次。"}
              </p>
              <p>不能归到单帖的下载不分配给任何一篇帖子。任务明细与活动汇总分别校验权限。</p>
              {campaignView && campaign.tasks.length > 0 ? (
                <p className="text-sm">
                  引用这个活动的任务：
                  {campaign.tasks.map((task, index) => (
                    <span key={task.id}>
                      {index > 0 ? "、" : ""}
                      <Link href={promotionHref(task.id)} className="text-[#095DC2] hover:underline">
                        {task.code}
                      </Link>
                      （{PROMOTION_ENTRY_LABELS[task.entryType]}）
                    </span>
                  ))}
                </p>
              ) : null}
            </>
          ) : (
            <>
              <p>推广编号 {entryCode} 随入口进入落地页，再传给双店专用跳转地址。</p>
              <p>下载按钮 → 平台保存跳转记录 → 自动转往已核验商店活动地址。</p>
            </>
          )}
          <p className="text-sm break-all">
            App：{config.appName}　｜　活动：{config.campaignCode}　｜　落地页：
            {config.landingUrl ?? "未配置"}
            　｜　接入状态：{INTEGRATION_STATUS_LABELS[config.integrationStatus]}
          </p>
          <p className="flex flex-wrap gap-4 text-sm">
            <Link href={taskHref(funnel.task.id)} className="text-[#095DC2] hover:underline">
              查看任务详情
            </Link>
            {isHttpUrl(postUrl) ? (
              <a
                href={postUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="text-[#095DC2] hover:underline"
              >
                原帖 ↗
              </a>
            ) : (
              <span className="text-muted-foreground">原帖：还没有登记有效回执</span>
            )}
          </p>
        </div>
      </Panel>

      <Panel title="推广链路">
        <div className="flex flex-col gap-2">
          {isDirectMode ? (
            <>
              <p className="text-xl font-bold text-[#17233D]">
                自研智能短链有效访问 {funnel.smartVisits} 次（iOS {funnel.osBreakdown.ios} / Android{" "}
                {funnel.osBreakdown.android} / 其他 {funnel.osBreakdown.other}）→ 官方商店分流 {totalClicks}{" "}
                次
              </p>
              {funnel.masterLink ? (
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <code className="rounded bg-[#F2F7FF] px-2 py-1 font-mono break-all text-[#0F3D7A]">
                    {funnel.masterLink.derivedUrl}
                  </code>
                  <Button size="sm" variant="outline" onClick={() => void copyTaskDerivedLink()}>
                    复制专属链接
                  </Button>
                  <span className="text-muted-foreground">
                    {funnel.masterLink.promotionCode} · 配置 v{funnel.masterLink.configVersion} ·{" "}
                    {PROMOTION_MODE_LABELS[funnel.mode]} ·{" "}
                    {IOS_FALLBACK_MODE_LABELS[funnel.masterLink.iosFallbackMode]}
                  </span>
                </div>
              ) : null}
              <p className="text-muted-foreground">
                直跳模式下不经过落地页到达与下载按钮；机器人与 test=1 试跳流量自动排除，跨口径转化率固定显示
                —。
              </p>
            </>
          ) : (
            <>
              <p className="text-xl font-bold text-[#17233D]">
                推广入口访问 {data.entryVisits} 次 → 落地页实际到达 {figures.arrivals} 次 → 平台商店跳转{" "}
                {totalClicks} 次
              </p>
              <p>
                默认有效次数；同一按钮动作重试只计一次，前端诊断不重复累计。去重会话另列：
                {data.uniqueSessions} 次。
              </p>
              <p className="text-muted-foreground">
                落地页需真实上报到达；商店跳转由平台专用地址记录，跨口径转化率暂显示 —。
              </p>
            </>
          )}
        </div>
      </Panel>

      <Panel title="官方商店数据与平台记录">
        <div className="grid gap-4 md:grid-cols-2">
          {PLATFORMS.map((platform) => (
            <section key={platform} className="rounded-lg bg-[#F7FAFF] p-4">
              <h3 className="text-[17px] font-bold text-[#17233D]">
                {campaignView ? "活动汇总 · " : ""}
                {platform === "ios" ? "iOS · App Store" : "Android · Google Play"}
              </h3>
              <ul className="mt-1 flex flex-col gap-0.5 text-[13px] leading-[22px] text-[#17233D]">
                {storeLines(campaignView ? "campaign" : "post", platform, figures).map((line) => (
                  <li key={line} className="break-words">
                    {line}
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </div>
      </Panel>

      <Panel title="仅计算相邻且可比的数据">
        <div className="flex flex-col gap-2">
          <p>按范围、用户/会话单位、归属层级、窗口及归因规则核对；仅同日期不足以认定可比。</p>
          <p>数据暂缺、样本不足、真实 0、无权限和取数失败分别显示。官方确认 0 才写 0；分母为 0 显示 —。</p>
        </div>
      </Panel>

      <Panel title={acceptanceTitle}>
        <div className="flex flex-col gap-2">
          <p>{lineOf11a}</p>
          <p>
            11B：{reportStatusText("ios", reports.ios)}；{reportStatusText("android", reports.android)}。
          </p>
          <p>两端都有核验过的官方结果才算验收；官方数据可用后重新导入，需要复核时由项目负责人安排。</p>
        </div>
      </Panel>

      <div className="flex flex-wrap items-center gap-3">
        <Button onClick={() => setDialog("report")}>核对 / 导入商店数据</Button>
        {campaignView ? (
          <Button render={<Link href={promotionHref(funnel.task.id)} />} nativeButton={false}>
            返回本帖漏斗
          </Button>
        ) : sharedTask ? null : (
          <Button
            render={<Link href={`${promotionHref(funnel.task.id)}?view=campaign`} />}
            nativeButton={false}
          >
            查看共享主页汇总
          </Button>
        )}
        <Button onClick={() => setDialog("clicks")}>查看跳转记录与回执</Button>
      </div>

      {dialog === "report" ? (
        <StoreReportDialog
          onOpenChange={closeDialog}
          taskId={funnel.task.id}
          taskCode={funnel.task.code}
          windowDay={window.day}
          campaign={campaignView}
          onSaved={() => router.refresh()}
        />
      ) : null}
      {dialog === "clicks" ? (
        <ClickLogDialog
          onOpenChange={closeDialog}
          heading={
            campaignView
              ? `共用活动 ${config.campaignCode} 的共用主页入口`
              : `${funnel.task.code} · 只读历史快照`
          }
          entryLabel={entryCode}
          campaignCode={config.campaignCode}
          postUrl={postUrl}
          events={events}
        />
      ) : null}
    </div>
  );
}
