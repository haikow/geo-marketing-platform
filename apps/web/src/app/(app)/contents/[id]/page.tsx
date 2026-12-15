// 稿件详情与编辑器入口：读取稿件、可选素材、发布账号、这篇稿件的发布任务，以及它当前的 App 推广入口。

import { getCore, isDomainError } from "@geo-platform/core";
import { AccessRestricted } from "@/components/app/access-restricted";
import { ContentEditor } from "@/components/app/content-editor";
import { getGenerationContext, listAssetsFor, requirePageActor } from "@/lib/server/pages";

export const metadata = { title: "内容编辑 / 详情" };

export default async function ContentPage({ params }: PageProps<"/contents/[id]">) {
  const actor = await requirePageActor();
  const { id } = await params;
  const core = getCore();

  const detail = await core.content
    .getContentDetail(actor, id)
    // 别人的稿件和根本不存在的稿件在这里是同一种结果（NOT_FOUND），页面只说无法访问。
    .catch((error: unknown) => {
      if (isDomainError(error) && error.code === "NOT_FOUND") return null;
      throw error;
    });
  if (!detail) return <AccessRestricted />;

  const [
    assets,
    account,
    accounts,
    catalog,
    tasks,
    generation,
    candidateJob,
    adviceJob,
    binding,
    promotionConfig,
    masterLink,
    platforms,
  ] = await Promise.all([
    listAssetsFor(actor),
    core.catalog.getChannelAccount(),
    core.catalog.listChannelAccounts(),
    // 没配置产品资料时页面照常可用，只是右侧少一张卡片的内容。
    core.catalog.getEffectiveCatalog().catch(() => null),
    // 没有发帖资格的员工读不了任务：对他们隐藏任务面板即可。
    core.publishing
      .listTasks(actor, { contentId: id, limit: 20 })
      .catch(() => ({ items: [], nextCursor: null })),
    getGenerationContext(actor),
    // 当天还没处理完的“修改想法/看素材”候选与 Hydrogen 诊断建议任务
    core.generation.candidateJobFor(actor, id),
    core.generation.contentAdviceJobFor(actor, id).catch(() => null),
    // 稿件当前的 App 推广入口、唯一主推广链接与全平台字典
    core.promotion.getBinding(actor, id).catch(() => null),
    core.promotion.getConfig().catch(() => null),
    core.promotion.getMasterLinkForContent(actor, id).catch(() => null),
    core.promotion.listPlatforms(true).catch(() => []),
  ]);

  return (
    <ContentEditor
      // 服务端数据变了就重新挂载，表单以最新版本为准。
      key={`${detail.id}:${detail.updatedAt.getTime()}:${detail.currentVersion?.revision ?? 0}`}
      detail={detail}
      assets={assets}
      account={account}
      accounts={accounts}
      tasks={tasks.items}
      canConfirmPublish={actor.scopes.includes("publish:confirm")}
      isAdmin={actor.scopes.includes("admin")}
      catalog={catalog}
      canRequest={generation.canRequest}
      pollLimitMs={generation.pollLimitMs}
      candidateJob={candidateJob}
      adviceJob={adviceJob}
      binding={binding}
      masterLink={masterLink}
      platforms={platforms}
      promotionConfig={promotionConfig}
    />
  );
}
