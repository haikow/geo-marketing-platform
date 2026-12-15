// 本人内容列表（PRD 3.4.3 / 4.5）：计数卡、筛选、表格、分页。只显示负责人本人的记录。
// 计数卡点一下就是筛选；筛选条件放在地址栏里，从详情返回时条件还在。

import type { ContentCounters, ContentListItem } from "@geo-platform/core";
import { getCore } from "@geo-platform/core";
import { type ContentFormat, type ContentTab, contentTabs, SOURCE_TYPE_LABELS } from "@geo-platform/shared";
import { cn } from "cn";
import Link from "next/link";
import type { ReactNode } from "react";
import { AiCreateDialog } from "@/components/app/ai-create-dialog";
import { cellClassName, DataTable } from "@/components/app/data-table";
import { PageHeader } from "@/components/app/page-header";
import { Panel } from "@/components/app/panel";
import { taskPill, versionPill } from "@/components/app/status-pill";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { formatStamp } from "@/lib/format";
import { taskHref } from "@/lib/links";
import { languageLabel } from "@/lib/locale";
import { getGenerationContext, listAssetsFor, requirePageActor } from "@/lib/server/pages";

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
/** 监测页“在新选题中引用”带过来的证据：页签加记录编号 */
const CITE_PATTERN = /^(seo|geo):([0-9a-f-]{36})$/i;
/** 爆款库“参考它创作”带过来的帖子编号 */
const VIRAL_PATTERN = /^[0-9a-f-]{36}$/i;

interface Filters {
  tab?: ContentTab;
  q?: string;
  from?: string;
  to?: string;
  cursor?: number;
}

function isTab(value: string | string[] | undefined): value is ContentTab {
  return typeof value === "string" && (contentTabs as readonly string[]).includes(value);
}

function textParam(value: string | string[] | undefined): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function listHref({ tab, q, from, to, cursor }: Filters): string {
  const params = new URLSearchParams();
  if (tab) params.set("tab", tab);
  if (q) params.set("q", q);
  if (from) params.set("from", from);
  if (to) params.set("to", to);
  if (cursor) params.set("cursor", String(cursor));
  const query = params.toString();
  return query ? `/?${query}` : "/";
}

export const metadata = { title: "内容列表" };

export default async function HomePage({ searchParams }: PageProps<"/">) {
  const actor = await requirePageActor("/");
  const params = await searchParams;
  const fromText = textParam(params.from);
  const toText = textParam(params.to);
  const cursorValue = Number(textParam(params.cursor));
  const filters: Filters = {
    tab: isTab(params.tab) ? params.tab : undefined,
    q: textParam(params.q)?.slice(0, 100),
    from: fromText && DATE_PATTERN.test(fromText) ? fromText : undefined,
    to: toText && DATE_PATTERN.test(toText) ? toText : undefined,
    cursor: Number.isInteger(cursorValue) && cursorValue > 0 ? cursorValue : undefined,
  };

  const core = getCore();
  const cite = typeof params.cite === "string" ? CITE_PATTERN.exec(params.cite) : null;
  const viralId = typeof params.viral === "string" && VIRAL_PATTERN.test(params.viral) ? params.viral : null;
  const angleRaw = textParam(params.angle);
  const viralAngle = angleRaw && /^\d+$/.test(angleRaw) ? Number.parseInt(angleRaw, 10) : undefined;
  const insightIdeaRaw = textParam(params.insightIdea);
  const viralInsightIdea =
    insightIdeaRaw && /^\d+$/.test(insightIdeaRaw) ? Number.parseInt(insightIdeaRaw, 10) : undefined;
  const commentRaw = textParam(params.comment);
  const viralCommentId = commentRaw && VIRAL_PATTERN.test(commentRaw) ? commentRaw : undefined;
  const formatRaw = textParam(params.format);
  const viralFormat: ContentFormat | undefined =
    formatRaw === "short_video" || formatRaw === "image_post" ? formatRaw : undefined;
  const [{ items, counters, nextCursor }, catalog, generation, todayJobs, citation, viralSeed, assets] =
    await Promise.all([
      core.content.listContents(actor, {
        tab: filters.tab,
        q: filters.q,
        from: filters.from,
        to: filters.to,
        cursor: filters.cursor,
        limit: 20,
      }),
      // 页面的说明文字里带上品牌和市场；没配置产品资料时只是少这几个字。
      core.catalog.getEffectiveCatalog().catch(() => null),
      getGenerationContext(actor),
      // 当天还没处理完的生成任务：读不到就当没有，不影响列表本身。
      core.generation.todayJobs(actor).catch(() => []),
      // 被引用的证据读不到（不是自己的、已不存在）就当没带，列表照常打开。
      cite
        ? core.geo
            .getCitation(actor, { scope: cite[1] === "seo" ? "seo" : "geo", id: cite[2] ?? "" })
            .catch(() => null)
        : null,
      // 爆款库的帖子读不到（已不存在）就当没带，列表照常打开。
      viralId
        ? core.viral
            .getIdeaSeed(actor, viralId, {
              angleIndex: viralAngle,
              insightIdeaIndex: viralInsightIdea,
              commentId: viralCommentId,
              format: viralFormat,
            })
            .catch(() => null)
        : null,
      listAssetsFor(actor).catch(() => []),
    ]);
  // 按“待发布 / 已发布 / 发布异常”筛选时，一行代表的是命中该卡的那条任务；其余看当前版本的进度。
  const showTask =
    filters.tab === "pending_publish" || filters.tab === "published" || filters.tab === "abnormal";

  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        title="内容列表"
        description={
          catalog
            ? `${catalog.brand.name} · ${languageLabel(catalog.product.market, catalog.product.language)} · 当前负责人记录`
            : "当前负责人记录"
        }
      >
        <Button render={<Link href="/contents/new" />} nativeButton={false}>
          人工创建
        </Button>
        {/* “AI 创建”是首页上的一个弹窗（交互原型 03），生成完成后进入稿件的编辑页。 */}
        <AiCreateDialog
          quota={generation.quota}
          catalog={catalog}
          assets={assets}
          canRequest={generation.canRequest}
          pollLimitMs={generation.pollLimitMs}
          todayJobs={todayJobs}
          citation={citation}
          // 爆款帖子只作题材：提醒员工写自己的原创内容，成稿照常要由人确认。
          seed={
            viralSeed
              ? {
                  text: viralSeed.text,
                  recommendedFormat: viralSeed.recommendedFormat,
                  note: "创作想法带入的是爆款帖子的 Hydrogen 拆解参考。它只是题材：Hydrogen 会结合我方生效产品事实生成原创内容；成稿需由你确认后才发布。",
                }
              : null
          }
        />
      </PageHeader>

      <CountCards counters={counters} filters={filters} />

      <Panel>
        <form method="get" className="flex flex-wrap items-end gap-3">
          {filters.tab ? <input type="hidden" name="tab" value={filters.tab} /> : null}
          <div className="flex flex-col gap-1">
            <label htmlFor="q" className="text-sm font-medium text-[#284469]">
              搜索标题、正文或编号
            </label>
            <Input id="q" name="q" defaultValue={filters.q ?? ""} maxLength={100} className="h-9 w-52" />
          </div>
          <div className="flex flex-col gap-1">
            <label htmlFor="from" className="text-sm font-medium text-[#284469]">
              开始日期
            </label>
            <Input id="from" name="from" type="date" defaultValue={filters.from ?? ""} className="h-9 w-36" />
          </div>
          <div className="flex flex-col gap-1">
            <label htmlFor="to" className="text-sm font-medium text-[#284469]">
              结束日期
            </label>
            <Input id="to" name="to" type="date" defaultValue={filters.to ?? ""} className="h-9 w-36" />
          </div>
          <Button type="submit">应用筛选</Button>
          {/* 清除只针对这一栏的搜索和日期；点了哪张计数卡保持不变。 */}
          <Button
            variant="outline"
            render={<Link href={listHref({ tab: filters.tab })} />}
            nativeButton={false}
          >
            清除筛选
          </Button>
        </form>

        <DataTable
          className="mt-5"
          head={["内容或任务", "稿件来源", "状态", "时间（上海）", "操作"]}
          empty={items.length === 0 ? "没有匹配记录。可清除筛选后重试。" : undefined}
        >
          {items.map((item) => (
            <ContentRow key={item.id} item={item} showTask={showTask} />
          ))}
        </DataTable>
      </Panel>

      {items.length > 0 ? (
        <div className="flex items-center justify-between text-sm text-muted-foreground">
          <span>本页 {items.length} 条</span>
          <div className="flex gap-2">
            {filters.cursor ? (
              <Button
                variant="outline"
                size="sm"
                render={<Link href={listHref({ ...filters, cursor: undefined })} />}
                nativeButton={false}
              >
                回到第一页
              </Button>
            ) : null}
            {nextCursor ? (
              <Button
                variant="outline"
                size="sm"
                render={<Link href={listHref({ ...filters, cursor: nextCursor })} />}
                nativeButton={false}
              >
                下一页
              </Button>
            ) : null}
          </div>
        </div>
      ) : null}

      {/* App 推广效果的入口固定在右下角（交互原型的首页）；运营总览只有发帖资格的员工能看。 */}
      {actor.scopes.includes("publish:confirm") ? (
        <Link
          href="/overview"
          className="fixed right-6 bottom-6 z-40 flex h-10 w-[280px] items-center justify-center rounded-lg bg-[#214F9E] text-sm font-bold text-white shadow-lg hover:bg-[#1B4489]"
        >
          查看 App 推广效果
        </Link>
      ) : null}
    </div>
  );
}

function CountCards({ counters, filters }: { counters: ContentCounters; filters: Filters }) {
  const cards: Array<{ tab?: ContentTab; label: string; value: number }> = [
    { label: "全部内容", value: counters.total },
    { tab: "pending_confirmation", label: "待确认", value: counters.pendingConfirmation },
    { tab: "pending_publish", label: "待发布", value: counters.pendingPublish },
    { tab: "published", label: "已发布", value: counters.published },
    { tab: "abnormal", label: "发布异常", value: counters.abnormal },
  ];
  return (
    // 计数不随筛选变化，始终是本人的全量（PRD 4.5）；选中的那张卡换边框和底色。
    <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
      {cards.map((card) => {
        const selected = filters.tab === card.tab;
        return (
          <Link
            key={card.label}
            href={listHref({ tab: card.tab, q: filters.q, from: filters.from, to: filters.to })}
            aria-current={selected ? "true" : undefined}
            className={cn(
              "rounded-lg border bg-card px-4 py-3 transition-colors hover:border-[#9DBCE3]",
              selected ? "border-[#1677FF] bg-[#EAF3FF] hover:border-[#1677FF]" : "border-border",
            )}
          >
            <span className="block text-sm text-foreground">{card.label}</span>
            <span className="mt-0.5 block text-2xl leading-tight font-bold tabular-nums">{card.value}</span>
          </Link>
        );
      })}
    </div>
  );
}

function Action({ href, children }: { href: string; children: ReactNode }) {
  return (
    <Button variant="outline" render={<Link href={href} />} nativeButton={false}>
      {children}
    </Button>
  );
}

function ContentRow({ item, showTask }: { item: ContentListItem; showTask: boolean }) {
  const task = showTask ? item.task : null;
  const source = <td className={cellClassName()}>{SOURCE_TYPE_LABELS[item.sourceType]}</td>;
  if (task) {
    return (
      <tr>
        <td className={cellClassName()}>
          <div className="text-foreground">{task.title || "（无标题）"}</div>
          {/* 行上显示任务锁定的版本；稿件后来又改过也不会跟着变。 */}
          <div className="mt-0.5 text-[11px] text-muted-foreground">
            {item.code} · v{task.versionNo}
          </div>
        </td>
        {source}
        <td className={cellClassName()}>{taskPill(task.status)}</td>
        <td className={cellClassName("whitespace-nowrap tabular-nums")}>
          <time dateTime={task.scheduledAt.toISOString()}>{formatStamp(task.scheduledAt)}</time>
        </td>
        <td className={cellClassName()}>
          <span className="flex items-center gap-3 whitespace-nowrap">
            <Action href={taskHref(task.id)}>查看任务</Action>
            {task.postUrl && /^https?:\/\//.test(task.postUrl) ? (
              <a
                href={task.postUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="text-[#095DC2] hover:underline"
              >
                原帖 ↗
              </a>
            ) : null}
          </span>
        </td>
      </tr>
    );
  }
  return (
    <tr>
      <td className={cellClassName()}>
        <div className="text-foreground">{item.title || item.excerpt || "（无标题）"}</div>
        <div className="mt-0.5 text-[11px] text-muted-foreground">
          {item.code} · v{item.versionNo}
        </div>
      </td>
      {source}
      <td className={cellClassName()}>{versionPill(item.versionStatus, item.sourceType)}</td>
      <td className={cellClassName("whitespace-nowrap tabular-nums")}>
        <time dateTime={item.updatedAt.toISOString()}>{formatStamp(item.updatedAt)}</time>
      </td>
      <td className={cellClassName()}>
        <Action href={`/contents/${item.id}`}>打开详情</Action>
      </td>
    </tr>
  );
}
