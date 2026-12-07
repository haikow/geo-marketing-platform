// 推广漏斗页（交互原型 373-3、385-2）：读取一条 App 推广任务的过程数字、官方结果和跳转记录。
// 带上 view=campaign 时看同一个活动的共用主页汇总。登记和查看都要求发帖资格，以 core 的判断为准。

import { getCore, isDomainError } from "@geo-platform/core";
import Link from "next/link";
import { AccessRestricted } from "@/components/app/access-restricted";
import { PageHeader } from "@/components/app/page-header";
import { Panel } from "@/components/app/panel";
import { PromotionFunnel } from "@/components/app/promotion-funnel";
import { Button } from "@/components/ui/button";
import { promotionHref, taskHref } from "@/lib/links";
import { requirePageActor } from "@/lib/server/pages";

export const metadata = { title: "推广漏斗" };

export default async function PromotionFunnelPage({
  params,
  searchParams,
}: PageProps<"/tasks/[id]/promotion">) {
  const { id } = await params;
  const actor = await requirePageActor(promotionHref(id));
  const query = await searchParams;
  const core = getCore();

  const funnel = await core.promotion.getFunnel(actor, id).catch((error: unknown) => {
    // 别人的任务和根本不存在的任务是同一种结果，页面只说无法访问。
    if (isDomainError(error) && error.code === "NOT_FOUND") return "missing";
    // 没有发帖资格的员工：页面照常打开，只给一句说明。
    if (isDomainError(error) && error.code === "FORBIDDEN") return "forbidden";
    throw error;
  });

  if (funnel === "missing") return <AccessRestricted returnHref="/tasks" />;
  if (funnel === null || funnel === "forbidden") {
    return (
      <div className="flex flex-col gap-5">
        <PageHeader title="发布任务详情 · 推广漏斗">
          <Button render={<Link href={taskHref(id)} />} nativeButton={false}>
            返回任务详情
          </Button>
        </PageHeader>
        <Panel>
          <p className="text-sm text-muted-foreground">
            {funnel === null
              ? "这个任务按普通内容发布，没有推广漏斗。"
              : "你的账号没有发帖资格，不能查看推广漏斗。"}
          </p>
        </Panel>
      </div>
    );
  }

  // 共用主页入口的任务，自己的漏斗就是活动级的，不需要再切换到汇总。
  const campaignView = query.view === "campaign" && funnel.entry.type !== "shared_home";
  const campaign = campaignView ? await core.promotion.getCampaignFunnel(actor, id).catch(() => null) : null;
  // 汇总里的记录跟着汇总一起取；单篇帖子看自己那条入口的。
  const events = campaign ? campaign.events : await core.promotion.listClicks(actor, id);

  return <PromotionFunnel funnel={funnel} campaign={campaign} events={events} />;
}
