// 新建人工稿件（交互原型 03.01“人工创建”）。

import { getCore } from "@geo-platform/core";
import { ContentEditor } from "@/components/app/content-editor";
import { getGenerationContext, listAssetsFor, requirePageActor } from "@/lib/server/pages";

export const metadata = { title: "人工创建" };

export default async function NewContentPage() {
  const actor = await requirePageActor("/contents/new");
  const core = getCore();
  const [assets, account, accounts, catalog, generation, promotionConfig, platforms] = await Promise.all([
    listAssetsFor(actor),
    core.catalog.getChannelAccount(),
    core.catalog.listChannelAccounts(),
    // 没配置产品资料时页面照常可用，只是右侧少一张卡片的内容。
    core.catalog.getEffectiveCatalog().catch(() => null),
    getGenerationContext(actor),
    // 新稿件还没有推广入口；接入配置读不到时按未配置显示。
    core.promotion.getConfig().catch(() => null),
    core.promotion.listPlatforms(true).catch(() => []),
  ]);

  return (
    <ContentEditor
      detail={null}
      assets={assets}
      account={account}
      accounts={accounts}
      tasks={[]}
      canConfirmPublish={actor.scopes.includes("publish:confirm")}
      isAdmin={actor.scopes.includes("admin")}
      catalog={catalog}
      canRequest={generation.canRequest}
      pollLimitMs={generation.pollLimitMs}
      candidateJob={null}
      binding={null}
      platforms={platforms}
      promotionConfig={promotionConfig}
    />
  );
}
