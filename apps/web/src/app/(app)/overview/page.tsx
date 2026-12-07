// 运营总览页（交互原型 271-2）：按上海自然日读取当前活动的过程指标和活动级的官方结果。
// 只有发帖资格的员工能看。日期放在地址栏里，筛选之后回到总览还能看到同一个条件。

import { getCore, isDomainError } from "@geo-platform/core";
import { businessDayRange, businessDayWindow, type StorePlatform } from "@geo-platform/shared";
import { PageHeader } from "@/components/app/page-header";
import { Panel } from "@/components/app/panel";
import { PromotionOverview } from "@/components/app/promotion-overview";
import { requirePageActor } from "@/lib/server/pages";

export const metadata = { title: "运营总览" };

const DAY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const PLATFORMS: readonly StorePlatform[] = ["ios", "android"];

export default async function OverviewPage({ searchParams }: PageProps<"/overview">) {
  const actor = await requirePageActor("/overview");
  const params = await searchParams;
  const core = getCore();
  // 地址栏里的日期格式或取值不对（例如 2 月 30 日）时，按没有筛选处理，去看今天。
  const requested = typeof params.day === "string" && DAY_PATTERN.test(params.day) ? params.day : null;
  const day = requested && businessDayRange(requested) ? requested : null;
  const today = businessDayWindow(new Date()).day;

  const overview = await core.promotion.getOverview(actor, day ? { day } : {}).catch((error: unknown) => {
    // 没有发帖资格的员工：页面照常打开，只给一句说明。
    if (isDomainError(error) && error.code === "FORBIDDEN") return null;
    throw error;
  });

  if (overview === null) {
    return (
      <div className="flex flex-col gap-5">
        <PageHeader
          title="运营总览"
          description="P0 统一查看 App 推广过程与官方下载结果；下方经营管理按 P1/P2 开放。"
        />
        <Panel>
          <p className="text-sm text-muted-foreground">你的账号没有发帖资格，不能查看 App 推广效果。</p>
        </Panel>
      </div>
    );
  }

  // 官方结果登记后要能看到是谁登记的；员工记录查不到时只留空，不影响页面。
  const registrantIds = PLATFORMS.map((platform) => overview.reports[platform]?.verifiedBy ?? null);
  const [events, brandName, ...registrants] = await Promise.all([
    core.promotion.listCampaignClicks(actor),
    core.catalog
      .getEffectiveCatalog()
      .then((catalog) => catalog?.brand.name ?? null)
      .catch(() => null),
    ...registrantIds.map((userId) =>
      userId ? core.identity.getEmployee(userId).catch(() => null) : Promise.resolve(null),
    ),
  ]);

  return (
    <PromotionOverview
      overview={overview}
      day={day}
      today={today}
      brandName={brandName}
      events={events}
      registrants={{
        ios: registrants[0]?.name ?? null,
        android: registrants[1]?.name ?? null,
      }}
    />
  );
}
