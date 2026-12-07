// 当前生效的产品资料：只读共享（PRD MVP-03）。AI 客户端写稿前先读这里。
import { getCore } from "@geo-platform/core";
import { apiRoute } from "@/lib/server/http";

export const GET = apiRoute({
  handler: async () => {
    const core = getCore();
    const [catalog, account] = await Promise.all([
      core.catalog.getEffectiveCatalog(),
      core.catalog.getChannelAccount(),
    ]);
    return {
      brand: catalog.brand,
      product: catalog.product,
      factVersion: catalog.factVersion,
      facts: catalog.facts,
      keywords: catalog.keywords,
      knowledge: catalog.knowledge,
      channelAccount: account,
      constraints: {
        market: catalog.product.market,
        language: catalog.product.language,
        channel: "Instagram 图文（一张图 + 文案），正文不超过 2200 字符",
        autoPublishAllowed: account?.apiStatus === "admitted",
      },
    };
  },
});
