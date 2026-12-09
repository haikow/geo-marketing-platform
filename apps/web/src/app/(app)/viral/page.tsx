// 爆款库：采集工具（instaHub）导入的爆款帖子——看视频、读文案、写拆解，带着参考进入创作。
// 帖子是全公司共享的参考资料，不是可以发布的授权素材；拆解各记各的（PRD 4.4“本人业务记录读取、编辑及确认”）。
// 筛选条件和打开的帖子都放在地址栏里，从详情返回时条件还在。

import { getCore, isDomainError, type ViralCounts, type ViralPostView } from "@geo-platform/core";
import {
  type ViralListScope,
  type ViralPostType,
  viralListScopes,
  viralPostTypes,
} from "@geo-platform/shared";
import { cn } from "cn";
import Link from "next/link";
import { Notice } from "@/components/app/notice";
import { PageHeader } from "@/components/app/page-header";
import { Panel } from "@/components/app/panel";
import { ViralAdminPanel } from "@/components/app/viral-admin-panel";
import { ViralPostDialog } from "@/components/app/viral-post-dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { formatDate } from "@/lib/format";
import { jsonify, requirePageActor } from "@/lib/server/pages";
import { formatCompact, viralDuration, viralTypeLabel } from "@/lib/viral";

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

interface Filters {
  scope: ViralListScope;
  type?: ViralPostType;
  q?: string;
  cursor?: number;
}

function scopeOf(value: string | string[] | undefined): ViralListScope {
  return typeof value === "string" && (viralListScopes as readonly string[]).includes(value)
    ? (value as ViralListScope)
    : "hot";
}

function typeOf(value: string | string[] | undefined): ViralPostType | undefined {
  return typeof value === "string" && (viralPostTypes as readonly string[]).includes(value)
    ? (value as ViralPostType)
    : undefined;
}

function listHref(filters: Filters, extra: { post?: string; cursor?: number } = {}): string {
  const params = new URLSearchParams();
  // 默认范围（爆款）不写进地址，地址短一些。
  if (filters.scope !== "hot") params.set("scope", filters.scope);
  if (filters.type) params.set("type", filters.type);
  if (filters.q) params.set("q", filters.q);
  const cursor = extra.cursor ?? filters.cursor;
  if (cursor) params.set("cursor", String(cursor));
  if (extra.post) params.set("post", extra.post);
  const query = params.toString();
  return query ? `/viral?${query}` : "/viral";
}

export const metadata = { title: "爆款库" };

export default async function ViralPage({ searchParams }: PageProps<"/viral">) {
  const actor = await requirePageActor("/viral");
  const params = await searchParams;
  const cursorValue = Number(typeof params.cursor === "string" ? params.cursor : "");
  const filters: Filters = {
    scope: scopeOf(params.scope),
    type: typeOf(params.type),
    q: typeof params.q === "string" && params.q.trim() ? params.q.trim().slice(0, 100) : undefined,
    cursor: Number.isInteger(cursorValue) && cursorValue > 0 ? cursorValue : undefined,
  };

  const core = getCore();
  const isAdmin = actor.scopes.includes("admin");
  const list = await core.viral.listPosts(actor, { ...filters, limit: 24 }).catch((error: unknown) => {
    // 没有查看范围的身份读不了爆款库：页面照常打开，只给一句说明。
    if (isDomainError(error) && error.code === "FORBIDDEN") return null;
    throw error;
  });

  if (list === null) {
    return (
      <div className="flex flex-col gap-5">
        <PageHeader title="爆款库" />
        <Panel>
          <p className="text-sm text-muted-foreground">你的账号没有查看爆款库的权限。</p>
        </Panel>
      </div>
    );
  }

  // 地址上带着某条帖子的编号时直接打开它；读不到（已不存在）就在列表上方说一声。
  const requested = typeof params.post === "string" && UUID_PATTERN.test(params.post) ? params.post : null;
  const [detail, source, lastImport] = await Promise.all([
    requested ? core.viral.getPost(actor, requested).catch(() => null) : null,
    isAdmin ? core.viral.getSource(actor).catch(() => null) : null,
    isAdmin ? core.viral.lastImport().catch(() => null) : null,
  ]);

  const empty =
    list.counts.all + list.counts.archived > 0 ? (
      <p>没有符合筛选条件的帖子。换一个范围，或清除筛选后再试。</p>
    ) : isAdmin ? (
      <p>
        爆款库还是空的。
        <a href="#viral-source" className="text-[#095DC2] hover:underline">
          到页面底部的“数据来源与导入”
        </a>
        保存采集工具的目录，再点“从 instaHub 导入”。
      </p>
    ) : (
      <p>爆款库还是空的。等管理员从采集工具（instaHub）导入后，这里会出现爆款帖子。</p>
    );

  return (
    <div className="flex flex-col gap-5">
      <PageHeader title="爆款库" description="采集到的爆款帖子：看视频、读文案、拆解，带着参考去创作" />

      <Notice>
        爆款帖子是别人发布的内容，只用来参考选题和写法：不要照搬原文，也不要把这里的图片、视频当成素材发布。
      </Notice>

      {requested && !detail ? <Notice tone="warning">要打开的那条帖子不存在。</Notice> : null}

      <CountCards counts={list.counts} filters={filters} />

      <Panel>
        <form method="get" className="flex flex-wrap items-end gap-3">
          <input type="hidden" name="scope" value={filters.scope} />
          <div className="flex flex-col gap-1">
            <label htmlFor="viral-type" className="text-sm font-medium text-[#284469]">
              帖子形式
            </label>
            <Select id="viral-type" name="type" defaultValue={filters.type ?? ""} className="w-36">
              <option value="">全部</option>
              {viralPostTypes.map((type) => (
                <option key={type} value={type}>
                  {viralTypeLabel(type)}
                </option>
              ))}
            </Select>
          </div>
          <div className="flex flex-col gap-1">
            <label htmlFor="viral-q" className="text-sm font-medium text-[#284469]">
              搜索作者、文案或来源
            </label>
            <Input
              id="viral-q"
              name="q"
              defaultValue={filters.q ?? ""}
              maxLength={100}
              className="h-9 w-64"
            />
          </div>
          <Button type="submit">应用筛选</Button>
          {/* 清除只针对形式和搜索；点了哪张计数卡保持不变。 */}
          <Button
            variant="outline"
            render={<Link href={listHref({ scope: filters.scope })} />}
            nativeButton={false}
          >
            清除筛选
          </Button>
        </form>

        {list.items.length === 0 ? (
          <div className="mt-5 rounded-lg border border-dashed border-[#CCD9E9] px-6 py-14 text-center text-sm text-muted-foreground">
            {empty}
          </div>
        ) : (
          <div className="mt-5 grid grid-cols-2 gap-4 sm:grid-cols-3 xl:grid-cols-4">
            {list.items.map((post) => (
              <PostCard key={post.id} post={post} href={listHref(filters, { post: post.id })} />
            ))}
          </div>
        )}
      </Panel>

      {list.items.length > 0 ? (
        <div className="flex items-center justify-between text-sm text-muted-foreground">
          <span>
            本页 {list.items.length} 条，共 {list.total} 条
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

      {/* 地址上带着帖子编号时打开详情；每换一条帖子都重新挂载，视频和表单从头上开始。 */}
      {detail ? (
        <ViralPostDialog
          key={detail.id}
          post={jsonify(detail)}
          listHref={listHref(filters)}
          canBreakdown={actor.scopes.includes("viral:write")}
          canArchive={isAdmin}
        />
      ) : null}

      {/* 数据来源目录里是服务器上的路径，导入又是受控操作：只有管理员看得到这一块。 */}
      {isAdmin && source ? (
        <ViralAdminPanel source={jsonify(source)} lastImport={lastImport ? jsonify(lastImport) : null} />
      ) : null}
    </div>
  );
}

/** 计数不随筛选变化，始终是全公司的全量；选中的那张卡换边框和底色。最后一张是去达人库的入口。 */
function CountCards({ counts, filters }: { counts: ViralCounts; filters: Filters }) {
  const cards: Array<{ scope: ViralListScope; label: string; value: number }> = [
    { scope: "hot", label: "爆款", value: counts.hot },
    { scope: "video", label: "含视频", value: counts.video },
    { scope: "all", label: "全部", value: counts.all },
    { scope: "archived", label: "已归档", value: counts.archived },
  ];
  return (
    <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
      {cards.map((card) => {
        const selected = filters.scope === card.scope;
        return (
          <Link
            key={card.scope}
            href={listHref({ ...filters, scope: card.scope, cursor: undefined })}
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
      <Link
        href="/creators"
        className="rounded-lg border border-border bg-card px-4 py-3 transition-colors hover:border-[#9DBCE3]"
      >
        <span className="block text-sm text-foreground">达人库</span>
        <span className="mt-0.5 block text-2xl leading-tight font-bold tabular-nums">{counts.creators}</span>
      </Link>
    </div>
  );
}

/** 列表里的一条帖子：封面（视频用它的封面图，没有封面就提示点开看视频）、名次、作者、文案和互动数。 */
function PostCard({ post, href }: { post: ViralPostView; href: string }) {
  const cover = post.media.find((item) => item.kind === "image")?.url ?? null;
  const video = post.media.find((item) => item.kind === "video") ?? null;
  const label = post.hotRank !== null ? `第 ${post.hotRank} 名` : post.hot ? "爆款" : null;
  return (
    <Link
      href={href}
      title={post.caption || undefined}
      className="group flex flex-col overflow-hidden rounded-lg border border-border bg-card transition-colors hover:border-[#9DBCE3]"
    >
      <div className="relative aspect-[4/5] overflow-hidden bg-[#0E1A2B]">
        {cover ? (
          // 图片在登录后才能读的本机素材目录里，next/image 的优化器不带 Cookie，取不到，所以直接用 img。
          // biome-ignore lint/performance/noImgElement: 素材图来自本站，尺寸不固定
          <img
            src={cover}
            alt=""
            loading="lazy"
            className="size-full object-cover transition-transform group-hover:scale-[1.02]"
          />
        ) : (
          <div className="flex size-full flex-col items-center justify-center gap-2 px-4 text-center text-xs text-[#B9CAE3]">
            <span aria-hidden className="text-3xl leading-none">
              ▶
            </span>
            <span>{post.mediaOnly ? "只有下载好的文件" : video ? "点开看视频" : "还没有下载图片和视频"}</span>
          </div>
        )}
        {label ? (
          <span
            className={cn(
              "absolute top-2 left-2 rounded px-2 py-0.5 text-xs font-bold text-white",
              post.hotRank !== null ? "bg-[#1677FF]" : "bg-[#146B49]",
            )}
          >
            {label}
          </span>
        ) : null}
        {video ? (
          <span className="absolute right-2 bottom-2 rounded bg-black/70 px-1.5 py-0.5 text-xs text-white tabular-nums">
            ▶ {viralDuration(post.videoDurationMs)}
          </span>
        ) : null}
      </div>
      <div className="flex flex-1 flex-col gap-1 p-3">
        <p className="truncate text-xs text-[#516582]">
          @{post.mediaOnly ? "作者未知" : post.ownerUsername} · {viralTypeLabel(post.postType)} ·{" "}
          {formatDate(post.publishedAt)}
        </p>
        <p className="line-clamp-3 text-sm leading-snug text-foreground whitespace-pre-line">
          {post.caption || "（没有文案）"}
        </p>
        <p className="mt-auto pt-1 text-xs text-[#516582] tabular-nums">
          赞 {formatCompact(post.likeCount)} · 评论 {formatCompact(post.commentCount)} · 播放{" "}
          {formatCompact(post.playCount)}
        </p>
      </div>
    </Link>
  );
}
