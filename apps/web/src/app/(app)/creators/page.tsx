// 达人库（PRD GEO-AIG-007 KOL 外联的延伸）：爆款作者自动沉淀成达人，员工认领后登记邀约、回复和跟进。
// 系统只记录员工实际做过的事：不自动获取联系方式，不代发消息。
// 达人主档全公司共享；联系方式和建联经过属于负责人。筛选条件和打开的达人放在地址栏里。

import { type CreatorList, getCore, isDomainError } from "@geo-platform/core";
import {
  CREATOR_REJECTION_REASON_LABELS,
  CREATOR_STATUS_LABELS,
  type CreatorStatus,
  creatorEventKinds,
  creatorStatuses,
  VIRAL_PLATFORM_LABELS,
} from "@geo-platform/shared";
import { cn } from "cn";
import Link from "next/link";
import { CreatorDetailDialog } from "@/components/app/creator-detail-dialog";
import { CreatorAddButton } from "@/components/app/creator-dialogs";
import { CreatorReviewBench } from "@/components/app/creator-review-bench";
import { cellClassName, DataTable } from "@/components/app/data-table";
import { Notice } from "@/components/app/notice";
import { PageHeader } from "@/components/app/page-header";
import { Panel } from "@/components/app/panel";
import { creatorPill } from "@/components/app/status-pill";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { creatorHref } from "@/lib/links";
import { jsonify, requirePageActor } from "@/lib/server/pages";
import { formatCompact } from "@/lib/viral";

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const OWNER_SCOPES = ["mine", "unassigned"] as const;

type OwnerScope = (typeof OWNER_SCOPES)[number];

interface Filters {
  status?: CreatorStatus;
  q?: string;
  owner?: OwnerScope;
  view?: "list" | "bench";
  cursor?: number;
}

function oneOf<T extends string>(values: readonly T[], value: string | string[] | undefined): T | undefined {
  return typeof value === "string" && (values as readonly string[]).includes(value)
    ? (value as T)
    : undefined;
}

function listHref(filters: Filters, extra: { cursor?: number; view?: "list" | "bench" } = {}): string {
  const params = new URLSearchParams();
  if (filters.status) params.set("status", filters.status);
  if (filters.q) params.set("q", filters.q);
  if (filters.owner) params.set("owner", filters.owner);
  const view = extra.view ?? filters.view;
  if (view === "bench") params.set("view", "bench");
  const cursor = extra.cursor ?? filters.cursor;
  if (cursor) params.set("cursor", String(cursor));
  const query = params.toString();
  return query ? `/creators?${query}` : "/creators";
}

export const metadata = { title: "达人库" };

export default async function CreatorsPage({ searchParams }: PageProps<"/creators">) {
  const actor = await requirePageActor("/creators");
  const params = await searchParams;
  const cursorValue = Number(typeof params.cursor === "string" ? params.cursor : "");
  const filters: Filters = {
    status: oneOf(creatorStatuses, params.status),
    q: typeof params.q === "string" && params.q.trim() ? params.q.trim().slice(0, 100) : undefined,
    owner: oneOf(OWNER_SCOPES, params.owner),
    view: params.view === "bench" ? "bench" : "list",
    cursor: Number.isInteger(cursorValue) && cursorValue > 0 ? cursorValue : undefined,
  };

  const core = getCore();
  const list = await core.creators.list(actor, { ...filters, limit: 20 }).catch((error: unknown) => {
    // 没有查看范围的身份读不了达人库：页面照常打开，只给一句说明。
    if (isDomainError(error) && error.code === "FORBIDDEN") return null;
    throw error;
  });

  if (list === null) {
    return (
      <div className="flex flex-col gap-5">
        <PageHeader title="达人库" />
        <Panel>
          <p className="text-sm text-muted-foreground">你的账号没有查看达人库的权限。</p>
        </Panel>
      </div>
    );
  }

  // 地址上带着某位达人的编号时直接打开；读不到（不是自己负责的、或已不存在）就在列表上方说一声。
  const requested =
    typeof params.creator === "string" && UUID_PATTERN.test(params.creator) ? params.creator : null;
  const detail = requested ? await core.creators.get(actor, requested).catch(() => null) : null;
  // “去登记跟进”带过来的：打开详情时直接进入这一种记录的表单。
  const log = oneOf(creatorEventKinds, params.log);
  // 关掉表单后回到的详情地址不带这个参数，刷新页面不会再弹一次。
  const detailHref = requested ? creatorHref(requested) : "";

  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        title="达人库"
        description="爆款作者自动沉淀在这里。支持极速审核台（近 12 帖中位数波动图 + 12 宫格视觉预审 + A/D/S 快捷键分流）与个性化破冰草稿"
      >
        <div className="flex flex-wrap items-center gap-2">
          <Button
            variant={filters.view === "bench" ? "outline" : "default"}
            size="sm"
            render={<Link href={listHref(filters, { view: "list" })} />}
            nativeButton={false}
          >
            📋 列表视图
          </Button>
          <Button
            variant={filters.view === "bench" ? "default" : "outline"}
            size="sm"
            render={
              <Link
                href={listHref(
                  { ...filters, status: filters.status ?? "candidate", cursor: undefined },
                  { view: "bench" },
                )}
              />
            }
            nativeButton={false}
          >
            ⚡ 达人审核台（A/D/S 秒审）
          </Button>
          <CreatorAddButton />
        </div>
      </PageHeader>

      {requested && !detail ? <Notice tone="warning">要打开的那位达人不存在或无权访问。</Notice> : null}

      <StatusCards counts={list.counts} filters={filters} />

      {list.dueToday.length > 0 ? (
        // 我负责的、约在今天或以前要跟进的，放在筛选前面，进页面先看到。
        <Panel title={`今日待跟进（${list.dueToday.length}）`}>
          <ul className="flex flex-col gap-2">
            {list.dueToday.map((creator) => (
              <li key={creator.id} className="flex flex-wrap items-center gap-3 text-sm">
                <Avatar src={creator.coverUrl} />
                <Link href={creatorHref(creator.id)} className="font-medium hover:underline">
                  @{creator.username}
                </Link>
                {creatorPill(creator.status)}
                <span className="text-muted-foreground">下次跟进：{creator.nextFollowUpDate}</span>
                <Link
                  href={`${creatorHref(creator.id)}&log=follow_up`}
                  className="ml-auto text-[#095DC2] hover:underline"
                >
                  去登记跟进
                </Link>
              </li>
            ))}
          </ul>
        </Panel>
      ) : null}

      {filters.view === "bench" ? (
        <CreatorReviewBench creators={jsonify(list.items)} canWrite={actor.scopes.includes("viral:write")} />
      ) : null}

      <Panel>
        <form method="get" className="flex flex-wrap items-end gap-3">
          {filters.status ? <input type="hidden" name="status" value={filters.status} /> : null}
          {filters.view === "bench" ? <input type="hidden" name="view" value="bench" /> : null}
          <div className="flex flex-col gap-1">
            <label htmlFor="creator-owner" className="text-sm font-medium text-[#284469]">
              负责人
            </label>
            <Select id="creator-owner" name="owner" defaultValue={filters.owner ?? ""} className="w-40">
              <option value="">全部达人</option>
              <option value="mine">我负责的</option>
              <option value="unassigned">还没人认领的</option>
            </Select>
          </div>
          <div className="flex flex-col gap-1">
            <label htmlFor="creator-q" className="text-sm font-medium text-[#284469]">
              搜索账号名、昵称或备注
            </label>
            <Input
              id="creator-q"
              name="q"
              defaultValue={filters.q ?? ""}
              maxLength={100}
              className="h-9 w-64"
            />
          </div>
          <Button type="submit">应用筛选</Button>
          {/* 清除只针对负责人和搜索；点了哪张状态卡保持不变。 */}
          <Button
            variant="outline"
            render={<Link href={listHref({ status: filters.status })} />}
            nativeButton={false}
          >
            清除筛选
          </Button>
        </form>

        <DataTable
          className="mt-5"
          head={["达人", "平台", "中位数 / 爆款", "预估契合度", "负责人", "建联状态", "下次跟进", "操作"]}
          // 达人一列吃掉剩余宽度、超出省略；其余列按内容宽度排，按钮不会被挤到折行。
          columns={["fill", "content", "content", "content", "content", "content", "content", "content"]}
          empty={
            list.items.length === 0 ? "没有匹配的达人。可清除筛选后重试，或点“登记达人”手工登记。" : undefined
          }
        >
          {list.items.map((creator) => {
            const unclaimed = creator.ownerId === null;
            return (
              <tr key={creator.id}>
                <td className={cellClassName()}>
                  <span className="flex min-w-0 items-center gap-2">
                    <Avatar src={creator.coverUrl} />
                    <span className="min-w-0">
                      <Link
                        href={creatorHref(creator.id)}
                        className="block truncate text-foreground hover:underline"
                      >
                        {creator.displayName || `@${creator.username}`}
                      </Link>
                      <span className="block truncate text-[11px] text-muted-foreground">
                        @{creator.username}
                        {creator.visualSceneTags.length > 0
                          ? ` · ${creator.visualSceneTags.slice(0, 2).join(" / ")}`
                          : ""}
                      </span>
                    </span>
                  </span>
                </td>
                <td className={cellClassName("whitespace-nowrap")}>
                  {VIRAL_PLATFORM_LABELS[creator.platform]}
                </td>
                <td className={cellClassName("whitespace-nowrap tabular-nums")}>
                  中位{" "}
                  {creator.medianPlayCount !== null
                    ? `▶ ${formatCompact(creator.medianPlayCount)}`
                    : `♥ ${formatCompact(creator.medianLikeCount)}`}
                  <span className="block text-[11px] text-muted-foreground">
                    爆款 {creator.hotCount} / 帖 {creator.postCount}
                    {creator.lowTrafficPostCount > 0 ? ` · 低流 ${creator.lowTrafficPostCount}` : ""}
                  </span>
                </td>
                <td className={cellClassName("whitespace-nowrap tabular-nums")}>
                  <span
                    className={cn(
                      "rounded-full px-2 py-0.5 text-xs font-semibold",
                      creator.preScreenScore >= 70
                        ? "bg-[#E8F7F0] text-[#146B49]"
                        : creator.preScreenScore >= 48
                          ? "bg-[#EAF3FF] text-[#165BD5]"
                          : "bg-[#FFF2F0] text-[#BF2930]",
                    )}
                  >
                    {creator.preScreenScore}%
                  </span>
                </td>
                <td className={cellClassName("whitespace-nowrap")}>
                  {unclaimed ? (
                    <span className="text-muted-foreground">还没人认领</span>
                  ) : (
                    (creator.ownerName ?? "—")
                  )}
                </td>
                <td className={cellClassName("whitespace-nowrap")}>
                  {creatorPill(creator.status)}
                  {creator.rejectionReason ? (
                    <span className="mt-0.5 block text-[11px] text-[#BF2930]">
                      {CREATOR_REJECTION_REASON_LABELS[creator.rejectionReason]}
                    </span>
                  ) : null}
                </td>
                <td className={cellClassName("whitespace-nowrap tabular-nums")}>
                  {creator.nextFollowUpDate ?? "—"}
                </td>
                <td className={cellClassName("whitespace-nowrap")}>
                  <Button
                    variant="outline"
                    size="sm"
                    render={<Link href={creatorHref(creator.id)} />}
                    nativeButton={false}
                  >
                    {unclaimed && actor.scopes.includes("viral:write") ? "查看并认领" : "查看详情"}
                  </Button>
                </td>
              </tr>
            );
          })}
        </DataTable>
      </Panel>

      {list.items.length > 0 ? (
        <div className="flex items-center justify-between text-sm text-muted-foreground">
          <span>
            本页 {list.items.length} 位，共 {list.total} 位
          </span>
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
            {list.nextCursor ? (
              <Button
                variant="outline"
                size="sm"
                render={<Link href={listHref(filters, { cursor: list.nextCursor })} />}
                nativeButton={false}
              >
                下一页
              </Button>
            ) : null}
          </div>
        </div>
      ) : null}

      {/* 地址上带着达人编号时打开详情；保存后服务端重新读一遍，弹窗里的内容跟着更新。 */}
      {detail ? (
        <CreatorDetailDialog
          key={detail.id}
          creator={jsonify(detail)}
          listHref={listHref(filters)}
          detailHref={detailHref}
          initialForm={log}
          canWrite={actor.scopes.includes("viral:write")}
        />
      ) : null}
    </div>
  );
}

/** 计数不随状态筛选变化；选中的那张卡换边框和底色。 */
function StatusCards({ counts, filters }: { counts: CreatorList["counts"]; filters: Filters }) {
  const cards: Array<{ status?: CreatorStatus; label: string; value: number }> = [
    { label: "全部", value: counts.all },
    ...creatorStatuses.map((status) => ({
      status,
      label: CREATOR_STATUS_LABELS[status],
      value: counts[status],
    })),
  ];
  return (
    <div className="grid grid-cols-3 gap-3 lg:grid-cols-6">
      {cards.map((card) => {
        const selected = filters.status === card.status;
        return (
          <Link
            key={card.label}
            href={listHref({ ...filters, status: card.status, cursor: undefined })}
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

/** 头像位：有名下帖子的封面就用它，没有就放一个 @。 */
function Avatar({ src }: { src: string | null }) {
  if (!src) {
    return (
      <span
        aria-hidden
        className="grid size-9 shrink-0 place-items-center rounded-md bg-[#EFF4FA] text-sm text-[#294873]"
      >
        @
      </span>
    );
  }
  // 封面在登录后才能读的本机素材目录里，next/image 的优化器不带 Cookie，取不到，所以直接用 img。
  // biome-ignore lint/performance/noImgElement: 素材图来自本站，尺寸不固定
  return <img src={src} alt="" loading="lazy" className="size-9 shrink-0 rounded-md object-cover" />;
}
