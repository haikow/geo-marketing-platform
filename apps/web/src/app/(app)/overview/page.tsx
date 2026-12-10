// 运营总览页（交互原型 271-2）：按上海自然日与多周期（默认最近 7 天）读取四区推广效果与官方核验结果。
// 只有具备发帖资格的员工能查看；周期和四区统一筛选保存在地址栏，刷新或返回后条件保持不变。

import { getCore, isDomainError } from "@geo-platform/core";
import { businessDayWindow, overviewPeriodTypes, type StorePlatform } from "@geo-platform/shared";
import { PageHeader } from "@/components/app/page-header";
import { Panel } from "@/components/app/panel";
import { PromotionOverview } from "@/components/app/promotion-overview";
import { requirePageActor } from "@/lib/server/pages";

export const metadata = { title: "运营总览" };

const PLATFORMS: readonly StorePlatform[] = ["ios", "android"];

export default async function OverviewPage({ searchParams }: PageProps<"/overview">) {
  const actor = await requirePageActor("/overview");
  const params = await searchParams;
  const core = getCore();
  const today = businessDayWindow(new Date()).day;

  const queryInput: Record<string, string> = {};
  if (
    typeof params.period === "string" &&
    (overviewPeriodTypes as readonly string[]).includes(params.period)
  ) {
    queryInput.period = params.period;
  } else if (typeof params.day === "string") {
    queryInput.period = "day";
  } else {
    queryInput.period = "recent";
  }

  for (const key of [
    "day",
    "start",
    "end",
    "platform",
    "contentId",
    "account",
    "placement",
    "trafficType",
    "publishInstance",
    "coverageStatus",
    "mode",
    "sourceDetection",
    "sortBy",
    "videoSortBy",
  ] as const) {
    const val = params[key];
    if (typeof val === "string" && val.trim().length > 0) {
      queryInput[key] = val.trim();
    }
  }

  const overview = await core.promotion.getOverview(actor, queryInput).catch(async (error: unknown) => {
    if (isDomainError(error) && error.code === "FORBIDDEN") return null;
    // 地址栏日期如果被手改成非法或未来日期，自动回退到默认最近 7 天，避免白屏报错
    if (isDomainError(error) && error.code === "VALIDATION") {
      return core.promotion.getOverview(actor, { period: "recent" });
    }
    throw error;
  });

  if (overview === null) {
    return (
      <div className="flex flex-col gap-5">
        <PageHeader
          title="运营总览"
          description="P0 统一查看全平台推广短链、双店官方下载与多周期效果看板。"
        />
        <Panel>
          <p className="text-sm text-muted-foreground">你的账号没有发帖资格，不能查看 App 推广效果。</p>
        </Panel>
      </div>
    );
  }

  const registrantIds = PLATFORMS.map((platform) => overview.reports[platform]?.verifiedBy ?? null);
  const [events, platforms, brandName, ...registrants] = await Promise.all([
    core.promotion.listCampaignClicks(actor),
    core.promotion.listPlatforms(true).catch(() => []),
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
      platforms={platforms}
      isAdmin={actor.scopes.includes("admin")}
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
