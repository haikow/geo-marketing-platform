"use client";

// 爆款帖子的详情弹窗：看图片和视频、读文案和互动数、写自己的拆解，再带着参考去创作。
// 规则都在 core：这里只收集输入，把服务端打回来的原因原样显示给员工。
// 图片直接用 <img>：文件在登录后才能读的本机素材目录里，next/image 的优化器不带 Cookie，取不到。

import type { ViralPostView } from "@geo-platform/core";
import { VIRAL_PLATFORM_LABELS } from "@geo-platform/shared";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { toast } from "sonner";
import { AppDialog } from "@/components/app/app-dialog";
import { Notice } from "@/components/app/notice";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { api, errorMessage, type Jsonified } from "@/lib/api-client";
import { formatDate } from "@/lib/format";
import { creatorHref, viralCreateHref } from "@/lib/links";
import { formatCompact, viralDuration, viralTypeLabel } from "@/lib/viral";

type Post = Jsonified<ViralPostView>;

/** 拆解的六个方面：字段名和契约一一对应，提示语说明这一项该写什么。 */
const BREAKDOWN_FIELDS = [
  ["hook", "开头钩子", "前几秒靠什么让人停下来"],
  ["structure", "内容结构", "怎么展开、怎么收尾"],
  ["rhythm", "文案节奏", "句子长短、信息密度、什么时候抛出重点"],
  ["visual", "画面风格", "构图、色调、转场"],
  ["bgm", "配乐", "音乐和声音怎么配合画面"],
  ["note", "可用之处", "下次自己写的时候可以借什么"],
] as const;

type BreakdownField = (typeof BREAKDOWN_FIELDS)[number][0];

/** 一项互动数：很大的数简写，鼠标停上去能看到完整数字。 */
function Count({ label, value }: { label: string; value: number | null }) {
  return (
    <div title={value === null ? undefined : value.toLocaleString("zh-CN")}>
      <span className="block text-xs text-muted-foreground">{label}</span>
      <span className="text-sm font-medium tabular-nums">{formatCompact(value)}</span>
    </div>
  );
}

/** 只有 http(s) 的链接才当成可以点开的原帖。 */
function isHttpUrl(value: string | null): value is string {
  return typeof value === "string" && /^https?:\/\//.test(value);
}

function formOf(breakdown: Post["breakdown"]): Record<BreakdownField, string> {
  return {
    hook: breakdown?.hook ?? "",
    structure: breakdown?.structure ?? "",
    rhythm: breakdown?.rhythm ?? "",
    visual: breakdown?.visual ?? "",
    bgm: breakdown?.bgm ?? "",
    note: breakdown?.note ?? "",
  };
}

interface ViralPostDialogProps {
  post: Post;
  /** 关掉后回到的列表地址（带着筛选条件） */
  listHref: string;
  /** 有没有“登记拆解与达人建联”的范围：决定能不能写拆解 */
  canBreakdown: boolean;
  /** 归档是受控操作：只有管理员看得到 */
  canArchive: boolean;
}

export function ViralPostDialog({ post, listHref, canBreakdown, canArchive }: ViralPostDialogProps) {
  const router = useRouter();
  const video = post.media.find((item) => item.kind === "video") ?? null;
  const images = post.media.filter((item) => item.kind === "image");
  // 大图位先放视频，没有视频时放第一张图；点缩略图可以换成别的图，或回到视频。
  const [shownImage, setShownImage] = useState<string | null>(video ? null : (images[0]?.url ?? null));
  const [breakdown, setBreakdown] = useState(post.breakdown);
  const [form, setForm] = useState(() => formOf(post.breakdown));
  const [editing, setEditing] = useState(false);
  const [pending, setPending] = useState<"save" | "archive" | null>(null);
  const [error, setError] = useState<string | null>(null);

  function close() {
    router.replace(listHref, { scroll: false });
  }

  async function saveBreakdown() {
    if (pending) return;
    const input = Object.fromEntries(
      BREAKDOWN_FIELDS.map(([field]) => [field, form[field].trim()]),
    ) as Record<BreakdownField, string>;
    setPending("save");
    setError(null);
    try {
      const saved = await api<Post>(`/api/v1/viral/posts/${post.id}/breakdown`, {
        method: "PUT",
        body: JSON.stringify(input),
      });
      setBreakdown(saved.breakdown);
      setEditing(false);
      toast.success(saved.breakdown ? "拆解已保存" : "拆解已清空");
      router.refresh();
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      setPending(null);
    }
  }

  async function toggleArchive() {
    if (pending) return;
    setPending("archive");
    setError(null);
    try {
      await api<Post>(`/api/v1/viral/posts/${post.id}/archive`, {
        method: "POST",
        body: JSON.stringify({ archived: !post.archived }),
      });
      toast.success(post.archived ? "帖子已恢复" : "帖子已归档，可以在“已归档”里找到它");
      close();
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      setPending(null);
    }
  }

  const permalink = isHttpUrl(post.permalink) ? post.permalink : null;
  const rankText = post.hotRank !== null ? ` · 榜单第 ${post.hotRank} 名` : post.hot ? " · 爆款" : "";

  return (
    <AppDialog
      open
      onOpenChange={(next) => {
        if (!next) close();
      }}
      title={post.mediaOnly ? "只有下载好的文件" : `@${post.ownerUsername} 的帖子`}
      className="sm:max-w-[980px]"
      footerLeft={
        <Button variant="outline" onClick={close}>
          关闭
        </Button>
      }
      footer={
        <>
          {canArchive ? (
            <Button variant="outline" onClick={toggleArchive} disabled={pending !== null}>
              {post.archived ? "恢复" : "归档"}
            </Button>
          ) : null}
          {permalink ? (
            <Button
              variant="outline"
              render={<a href={permalink} target="_blank" rel="noopener noreferrer" />}
              nativeButton={false}
            >
              查看原帖 ↗
            </Button>
          ) : null}
          {/* 回到首页的“AI 创建”，带着这条帖子作参考；成稿照常是待确认的 AI 稿。 */}
          <Button render={<Link href={viralCreateHref(post.id)} />} nativeButton={false}>
            参考它创作
          </Button>
        </>
      }
    >
      <div className="grid gap-4 sm:grid-cols-[minmax(0,5fr)_minmax(0,6fr)]">
        <div className="flex min-w-0 flex-col gap-2">
          {shownImage ? (
            // biome-ignore lint/performance/noImgElement: 素材图来自本站，尺寸不固定
            <img
              src={shownImage}
              alt={post.caption || "帖子图片"}
              className="max-h-[62vh] w-full rounded-md bg-[#0E1A2B] object-contain"
            />
          ) : video ? (
            // 视频按字节区间读取（/files/viral 支持 Range），可以先播再缓冲、拖进度条。
            // biome-ignore lint/a11y/useMediaCaption: 采集来的视频没有字幕文件
            <video
              key={post.id}
              controls
              preload="metadata"
              playsInline
              poster={images[0]?.url}
              src={video.url}
              className="max-h-[62vh] w-full rounded-md bg-[#0E1A2B]"
            >
              你的浏览器不支持播放视频。
            </video>
          ) : (
            <div className="flex aspect-[4/5] flex-col items-center justify-center gap-2 rounded-md bg-[#F2F7FF] px-6 text-center text-sm text-[#516582]">
              <p>这条帖子还没有下载图片和视频。</p>
              <p>在采集工具（instaHub）里对它执行下载，再由管理员到爆款库导入一次，这里就能看了。</p>
            </div>
          )}
          {video || images.length > 1 ? (
            <div className="flex flex-wrap gap-2">
              {video ? (
                <button
                  type="button"
                  onClick={() => setShownImage(null)}
                  aria-label="播放视频"
                  aria-pressed={shownImage === null}
                  className="relative size-14 overflow-hidden rounded-md border-2 border-transparent bg-[#0E1A2B] aria-pressed:border-[#1677FF]"
                >
                  {images[0] ? (
                    // biome-ignore lint/performance/noImgElement: 素材图来自本站，尺寸不固定
                    <img src={images[0].url} alt="" className="size-full object-cover" />
                  ) : null}
                  <span className="absolute inset-0 grid place-items-center text-xl text-white drop-shadow">
                    ▶
                  </span>
                </button>
              ) : null}
              {images.map((image) => (
                <button
                  key={image.id}
                  type="button"
                  onClick={() => setShownImage(image.url)}
                  aria-label={`看第 ${images.indexOf(image) + 1} 张图`}
                  aria-pressed={shownImage === image.url}
                  className="size-14 overflow-hidden rounded-md border-2 border-transparent aria-pressed:border-[#1677FF]"
                >
                  {/* biome-ignore lint/performance/noImgElement: 素材图来自本站，尺寸不固定 */}
                  <img src={image.url} alt="" className="size-full object-cover" />
                </button>
              ))}
            </div>
          ) : null}
        </div>

        <div className="flex min-w-0 flex-col gap-3">
          <div>
            {post.creatorId && !post.mediaOnly ? (
              <Link
                href={creatorHref(post.creatorId)}
                className="text-lg font-bold break-words hover:underline"
              >
                @{post.ownerUsername}
              </Link>
            ) : (
              <p className="text-lg font-bold break-words">
                {post.mediaOnly ? "作者未知" : `@${post.ownerUsername}`}
              </p>
            )}
            <p className="text-sm text-muted-foreground">
              {VIRAL_PLATFORM_LABELS[post.platform]} · {viralTypeLabel(post.postType)} ·{" "}
              {formatDate(post.publishedAt)}
              {rankText}
            </p>
            {post.mediaOnly ? (
              <p className="mt-1 text-sm text-[#6F450D]">
                采集工具里已经没有这条帖子的资料（可能是重置过数据），只剩下下载好的文件。
              </p>
            ) : null}
          </div>

          <div className="grid grid-cols-3 gap-x-4 gap-y-2 rounded-md bg-[#F7FAFF] p-3">
            <Count label="赞" value={post.likeCount} />
            <Count label="评论" value={post.commentCount} />
            <Count label="转发" value={post.repostCount} />
            <Count label="分享" value={post.shareCount} />
            <Count label="收藏" value={post.saveCount} />
            <Count label="播放" value={post.playCount} />
          </div>
          {/* 只有下载文件的帖子没有时长也没有互动数，这一行整个不显示。 */}
          {video && post.videoDurationMs ? (
            <p className="text-xs text-muted-foreground">
              视频 {viralDuration(post.videoDurationMs)}
              {post.capturedAtText ? ` · 采集于 ${post.capturedAtText}` : ""}
            </p>
          ) : post.likeCount !== null || post.capturedAtText ? (
            <p className="text-xs text-muted-foreground">
              互动数是采集时看到的
              {post.capturedAtText ? ` · 采集于 ${post.capturedAtText}` : ""}
            </p>
          ) : null}

          {post.sources.length > 0 ? (
            <div className="flex flex-wrap gap-1.5">
              {post.sources.map((source) => (
                <span key={source} className="rounded-full bg-[#EFF4FA] px-2 py-0.5 text-xs text-[#294873]">
                  {source}
                </span>
              ))}
            </div>
          ) : null}

          <div className="max-h-40 overflow-y-auto rounded-md border border-[#E3EAF3] p-3">
            <p className="text-sm leading-relaxed whitespace-pre-wrap break-words">
              {post.caption || "（没有文案）"}
            </p>
          </div>

          {canBreakdown ? (
            <section aria-label="我的拆解" className="flex flex-col gap-2">
              <h3 className="text-sm font-bold">我的拆解</h3>
              {!editing ? (
                <>
                  {breakdown ? (
                    <dl className="flex flex-col gap-1.5 text-sm">
                      {BREAKDOWN_FIELDS.filter(([field]) => breakdown[field]).map(([field, label]) => (
                        <div key={field}>
                          <dt className="inline font-medium text-[#284469]">{label}：</dt>
                          <dd className="inline whitespace-pre-wrap break-words">{breakdown[field]}</dd>
                        </div>
                      ))}
                    </dl>
                  ) : (
                    <p className="text-sm text-muted-foreground">
                      看明白它为什么受欢迎，记下来，下次“参考它创作”时会用上开头钩子。拆解只有你自己看得到。
                    </p>
                  )}
                  <div>
                    <Button variant="outline" size="sm" onClick={() => setEditing(true)}>
                      {breakdown ? "修改拆解" : "写拆解"}
                    </Button>
                  </div>
                </>
              ) : (
                <>
                  <div className="grid gap-2 sm:grid-cols-2">
                    {BREAKDOWN_FIELDS.map(([field, label, hint]) => (
                      <div key={field} className="flex flex-col gap-1">
                        <label htmlFor={`breakdown-${field}`} className="text-sm font-medium text-[#284469]">
                          {label}
                        </label>
                        <Textarea
                          id={`breakdown-${field}`}
                          rows={2}
                          maxLength={500}
                          placeholder={hint}
                          value={form[field]}
                          onChange={(event) =>
                            setForm((current) => ({ ...current, [field]: event.target.value }))
                          }
                        />
                      </div>
                    ))}
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <Button size="sm" onClick={saveBreakdown} disabled={pending !== null}>
                      {pending === "save" ? "正在保存…" : "保存拆解"}
                    </Button>
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => setEditing(false)}
                      disabled={pending !== null}
                    >
                      取消
                    </Button>
                    <span className="self-center text-xs text-muted-foreground">
                      全部留空等于清掉这份拆解。
                    </span>
                  </div>
                </>
              )}
            </section>
          ) : null}

          <Notice>
            “参考它创作”会把这条帖子的选题角度带进首页的“AI 创建”。爆款是别人发布的内容，只作参考：
            不要照搬原文，也不要把这里的图片、视频当成素材发布；成稿照常要由你确认后才会发布。
          </Notice>
          {error ? (
            <p role="alert" className="text-sm text-[#BF2930]">
              {error}
            </p>
          ) : null}
        </div>
      </div>
    </AppDialog>
  );
}
