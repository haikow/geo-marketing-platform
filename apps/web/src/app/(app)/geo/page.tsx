// GEO 监测优化（PRD 3.6；交互原型 05）：SEO 搜索证据与 GEO 回答证据两个页签。
// 证据全部由员工手工登记，提及率与可比差值的口径在 core 里算；这里只负责取数和决定打开哪条详情。
// 页签和选中的证据放在地址栏里，从别的页面回来还能打开同一条。

import { getCore, isDomainError } from "@geo-platform/core";
import type { ContentOption } from "@/components/app/geo-dialogs";
import { GeoMonitor } from "@/components/app/geo-monitor";
import { PageHeader } from "@/components/app/page-header";
import { Panel } from "@/components/app/panel";
import { requirePageActor } from "@/lib/server/pages";

export const metadata = { title: "GEO 监测优化" };

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default async function GeoPage({ searchParams }: PageProps<"/geo">) {
  const actor = await requirePageActor("/geo");
  const params = await searchParams;
  const scope = params.tab === "seo" ? "seo" : "geo";
  const evidenceId =
    typeof params.evidence === "string" && UUID_PATTERN.test(params.evidence) ? params.evidence : null;
  const core = getCore();

  // 没有读取范围的身份也能打开页面，只是看不到证据。
  const items = await core.geo.listEvidence(actor, scope).catch((error: unknown) => {
    if (isDomainError(error) && error.code === "FORBIDDEN") return null;
    throw error;
  });
  const [selected, contents] = await Promise.all([
    // 地址栏里的编号对不上任何一条自己的证据时就不打开详情，和不存在是同一种结果。
    evidenceId && items !== null
      ? core.geo.getEvidence(actor, { scope, id: evidenceId }).catch(() => null)
      : null,
    // 登记执行证据时可以关联自己的稿件。
    core.content
      .listContents(actor, { limit: 50 })
      .then((result): ContentOption[] =>
        result.items.map((item) => ({ id: item.id, code: item.code, title: item.title })),
      )
      .catch(() => []),
  ]);

  if (items === null) {
    return (
      <div className="flex flex-col gap-5">
        <PageHeader title="GEO 监测优化" description="美国 · en-US · 手工登记证据与同口径复查" />
        <Panel>
          <p className="text-sm text-muted-foreground">你的账号没有查看监测证据的权限。</p>
        </Panel>
      </div>
    );
  }

  return (
    <GeoMonitor
      scope={scope}
      items={items}
      selected={selected}
      contents={contents}
      canWrite={actor.scopes.includes("geo:write")}
    />
  );
}
