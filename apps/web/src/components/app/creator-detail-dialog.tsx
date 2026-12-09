"use client";

// 达人详情弹窗：资料、名下的爆款帖子、建联时间线。负责人在这里登记邀约、回复和跟进；
// 还没人负责的达人，有登记权限的员工可以认领。
// 建联经过和联系方式只有负责人和管理员看得到，这一点由服务端决定（creator.canManage）。

import type { CreatorDetailView } from "@geo-platform/core";
import {
  CREATOR_EVENT_LABELS,
  CREATOR_STATUS_LABELS,
  type CreatorEventKind,
  type CreatorStatus,
  VIRAL_PLATFORM_LABELS,
} from "@geo-platform/shared";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { toast } from "sonner";
import { AppDialog } from "@/components/app/app-dialog";
import { CreatorEditDialog, CreatorEventDialog } from "@/components/app/creator-dialogs";
import { creatorPill } from "@/components/app/status-pill";
import { Button } from "@/components/ui/button";
import { api, errorMessage, type Jsonified } from "@/lib/api-client";
import { formatDate, formatStamp } from "@/lib/format";
import { viralHref } from "@/lib/links";
import { formatCompact, viralTypeLabel } from "@/lib/viral";

type Creator = Jsonified<CreatorDetailView>;
type Form = CreatorEventKind | "edit" | null;

/** 登记按钮：各是哪一种记录。能不能点见 blockedFor。 */
const EVENT_ACTIONS: CreatorEventKind[] = ["outreach", "reply", "follow_up", "declined", "note"];

/**
 * 这个状态下不能登记的记录，以及给员工看的原因。
 * core 还会再拦一次，这里只是提前把按钮变灰并说明原因，免得填完一整张表单才被退回。
 */
function blockedFor(kind: CreatorEventKind, status: CreatorStatus): string | null {
  if (status === "declined" && (kind === "outreach" || kind === "follow_up")) {
    return "对方已拒绝，不再跟进；如果是标错了，先在资料里把状态改回来";
  }
  if (kind === "follow_up" && status === "candidate") {
    return "还没登记过邀约：先登记邀约，之后再登记跟进";
  }
  return null;
}

function statusLabel(value: string | null): string {
  return value ? ((CREATOR_STATUS_LABELS as Record<string, string>)[value] ?? value) : "—";
}

/** 只有 http(s) 的链接才当成可以点开的主页。 */
function isHttpUrl(value: string | null): value is string {
  return typeof value === "string" && /^https?:\/\//.test(value);
}

interface CreatorDetailDialogProps {
  creator: Creator;
  /** 关掉后回到的列表地址（带着筛选条件） */
  listHref: string;
  /** 这位达人的详情地址（不带“直接打开某种记录”的参数） */
  detailHref: string;
  /** 从“今日待跟进”进来时，直接打开这一种记录的表单 */
  initialForm?: CreatorEventKind;
  /** 有没有“登记拆解与达人建联”的范围：决定能不能认领和登记 */
  canWrite: boolean;
}

export function CreatorDetailDialog({
  creator,
  listHref,
  detailHref,
  initialForm,
  canWrite,
}: CreatorDetailDialogProps) {
  const router = useRouter();
  const [form, setForm] = useState<Form>(initialForm ?? null);
  const [claiming, setClaiming] = useState(false);
  const [error, setError] = useState<string | null>(null);

  function close() {
    router.replace(listHref, { scroll: false });
  }

  /** 关掉里面的表单。地址上带着“直接打开某种记录”的参数时换成详情地址，刷新页面不会再弹一次。 */
  function closeForm() {
    setForm(null);
    if (new URLSearchParams(window.location.search).has("log")) {
      router.replace(detailHref, { scroll: false });
    }
  }

  async function claim() {
    if (claiming) return;
    setClaiming(true);
    setError(null);
    try {
      await api(`/api/v1/creators/${creator.id}/claim`, { method: "POST" });
      toast.success(`已认领 @${creator.username}，接下来由你负责这位达人的建联`);
      router.refresh();
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      setClaiming(false);
    }
  }

  const profileUrl = isHttpUrl(creator.profileUrl) ? creator.profileUrl : null;
  /**
   * 保存成功：关掉表单，让服务端重新读一遍，弹窗里的状态和时间线跟着更新。
   * 从“去登记跟进”进来时地址上还带着参数，要换成详情地址（这次跳转本身就会重新读一遍）；
   * 跳转和刷新不能连着调用，两个请求抢着提交，地址会退回带参数的那个。
   */
  function saved() {
    setForm(null);
    if (new URLSearchParams(window.location.search).has("log")) {
      router.replace(detailHref, { scroll: false });
    } else {
      router.refresh();
    }
  }

  return (
    <AppDialog
      open
      onOpenChange={(next) => {
        if (!next) close();
      }}
      title={creator.displayName || `@${creator.username}`}
      // 没有昵称时标题已经是账号名，不再重复一遍。
      description={creator.displayName ? `@${creator.username}` : undefined}
      className="sm:max-w-[860px]"
      footerLeft={
        <Button variant="outline" onClick={close}>
          关闭
        </Button>
      }
      footer={
        creator.ownerId === null && canWrite ? (
          <Button onClick={claim} disabled={claiming}>
            {claiming ? "正在认领…" : "认领，由我负责建联"}
          </Button>
        ) : null
      }
    >
      <div className="flex flex-col gap-4">
        <section aria-label="达人资料" className="flex flex-col gap-2">
          <div className="flex items-start gap-3">
            {creator.coverUrl ? (
              // 封面是达人名下最好那条帖子的图片，在登录后才能读的本机素材目录里，所以直接用 img。
              // biome-ignore lint/performance/noImgElement: 素材图来自本站，尺寸不固定
              <img src={creator.coverUrl} alt="" className="size-14 shrink-0 rounded-lg object-cover" />
            ) : (
              <div className="grid size-14 shrink-0 place-items-center rounded-lg bg-[#EFF4FA] text-lg text-[#294873]">
                @
              </div>
            )}
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2">{creatorPill(creator.status)}</div>
              <p className="text-sm text-muted-foreground">
                {VIRAL_PLATFORM_LABELS[creator.platform]} · 粉丝{" "}
                {creator.followers === null ? "未知" : formatCompact(creator.followers)} · 名下帖子{" "}
                {creator.postCount}
                （爆款 {creator.hotCount}
                {creator.bestRank !== null ? `，最好第 ${creator.bestRank} 名` : ""}）
              </p>
            </div>
            {creator.canManage ? (
              <Button variant="outline" size="sm" onClick={() => setForm("edit")}>
                编辑资料
              </Button>
            ) : null}
          </div>
          <p className="text-sm text-muted-foreground">
            负责人：{creator.ownerName ?? "还没人认领"}
            {creator.source === "instahub" ? " · 由爆款作者自动沉淀进达人库" : ""}
          </p>
          {creator.bio ? <p className="text-sm whitespace-pre-wrap break-words">{creator.bio}</p> : null}
          {creator.tags.length > 0 ? (
            <div className="flex flex-wrap gap-1.5">
              {creator.tags.map((tag) => (
                <span key={tag} className="rounded-full bg-[#EFF4FA] px-2 py-0.5 text-xs text-[#294873]">
                  {tag}
                </span>
              ))}
            </div>
          ) : null}
          <div className="flex flex-wrap gap-x-5 gap-y-1 text-sm">
            {profileUrl ? (
              <a
                href={profileUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="text-[#095DC2] hover:underline"
              >
                主页 ↗
              </a>
            ) : null}
            {creator.contact ? <span>联系方式：{creator.contact}</span> : null}
          </div>
          {creator.note ? (
            <p className="text-sm whitespace-pre-wrap break-words">备注：{creator.note}</p>
          ) : null}
          <p className="text-sm text-muted-foreground">
            下次跟进：{creator.nextFollowUpDate ?? "没有安排"}
            {creator.lastContactAt ? ` · 上次联系 ${formatDate(creator.lastContactAt)}` : ""}
          </p>
        </section>

        <section aria-label="名下的帖子">
          <h3 className="mb-2 text-sm font-bold">名下的帖子（{creator.posts.length}）</h3>
          {creator.posts.length === 0 ? (
            <p className="text-sm text-muted-foreground">爆款库里还没有这位达人的帖子。</p>
          ) : (
            <ul className="grid grid-cols-3 gap-3 sm:grid-cols-5">
              {creator.posts.map((post) => (
                <li key={post.id}>
                  <Link
                    href={viralHref(post.id)}
                    title={post.caption || undefined}
                    className="group flex flex-col overflow-hidden rounded-md border border-border bg-card transition-colors hover:border-[#9DBCE3]"
                  >
                    <div className="relative aspect-[4/5] overflow-hidden bg-[#0E1A2B]">
                      {post.coverUrl ? (
                        // biome-ignore lint/performance/noImgElement: 素材图来自本站，尺寸不固定
                        <img
                          src={post.coverUrl}
                          alt=""
                          loading="lazy"
                          className="size-full object-cover transition-transform group-hover:scale-[1.02]"
                        />
                      ) : (
                        <div className="flex size-full flex-col items-center justify-center gap-1 px-2 text-center text-xs text-[#B9CAE3]">
                          <span aria-hidden className="text-2xl leading-none">
                            {post.hasVideo ? "▶" : "·"}
                          </span>
                          <span>{post.hasVideo ? "点开看视频" : "还没有下载图片和视频"}</span>
                        </div>
                      )}
                      {post.hotRank !== null ? (
                        <span className="absolute top-1 left-1 rounded bg-[#1677FF] px-1.5 py-0.5 text-[11px] font-bold text-white">
                          第 {post.hotRank} 名
                        </span>
                      ) : null}
                    </div>
                    <div className="flex flex-col gap-0.5 p-2">
                      <p className="truncate text-xs text-[#516582]">
                        {viralTypeLabel(post.postType)} · {formatDate(post.publishedAt)}
                      </p>
                      <p className="text-xs text-[#516582] tabular-nums">
                        赞 {formatCompact(post.likeCount)} · 播放 {formatCompact(post.playCount)}
                      </p>
                    </div>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section aria-label="建联记录">
          <h3 className="mb-2 text-sm font-bold">建联记录</h3>
          {creator.canManage ? (
            <>
              <div className="mb-2 flex flex-wrap gap-2">
                {EVENT_ACTIONS.map((kind) => {
                  const reason = blockedFor(kind, creator.status);
                  return (
                    <span key={kind} title={reason ?? undefined}>
                      <Button
                        variant="outline"
                        size="sm"
                        disabled={reason !== null}
                        onClick={() => setForm(kind)}
                        className="disabled:opacity-100"
                      >
                        {CREATOR_EVENT_LABELS[kind]}
                      </Button>
                    </span>
                  );
                })}
              </div>
              <p className="mb-2 text-xs text-muted-foreground">
                这里只是记录，系统不会替你给达人发消息；联系方式只能填员工实际拿到的。
              </p>
              {creator.events.length === 0 ? (
                <p className="text-sm text-muted-foreground">还没有登记过建联记录。</p>
              ) : (
                <ol className="flex flex-col divide-y divide-[#E7EDF4]">
                  {creator.events.map((event) => (
                    <li key={event.id} className="flex flex-col gap-0.5 py-2 text-sm">
                      <p>
                        <span className="font-medium text-[#284469]">{CREATOR_EVENT_LABELS[event.kind]}</span>{" "}
                        · {formatStamp(event.happenedAt)}
                        {event.createdByName ? ` · ${event.createdByName}` : ""}
                      </p>
                      <p className="whitespace-pre-wrap break-words">{event.text}</p>
                      {event.fromStatus !== event.toStatus ? (
                        <p className="text-xs text-muted-foreground">
                          状态：{statusLabel(event.fromStatus)} → {statusLabel(event.toStatus)}
                        </p>
                      ) : null}
                    </li>
                  ))}
                </ol>
              )}
            </>
          ) : (
            <p className="text-sm text-muted-foreground">建联经过和联系方式只有负责人和管理员看得到。</p>
          )}
        </section>

        {error ? (
          <p role="alert" className="text-sm text-[#BF2930]">
            {error}
          </p>
        ) : null}
      </div>

      {form === "edit" ? <CreatorEditDialog creator={creator} onClose={closeForm} onSaved={saved} /> : null}
      {form !== null && form !== "edit" ? (
        <CreatorEventDialog creator={creator} kind={form} onClose={closeForm} onSaved={saved} />
      ) : null}
    </AppDialog>
  );
}
