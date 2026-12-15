"use client";

// 爆款帖子的详情弹窗：看图片和视频、点一下直接驱动连接手机打开原帖采集评论并按指令让 Hydrogen 深度看评论、
// 用 Hydrogen 一键多模态拆解视频与文案、获取我方产品改编建议与原创切入角度，并一键带入“AI 创建”。

import type {
  GenerationJobView,
  ShootingOrderDetailView,
  ViralPostPhoneCollectResult,
  ViralPostView,
} from "@geo-platform/core";
import {
  VIRAL_COMMENT_BADGE_LABELS,
  VIRAL_PLATFORM_LABELS,
  type ViralCommentBadge,
} from "@geo-platform/shared";
import { cn } from "cn";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { AppDialog } from "@/components/app/app-dialog";
import { inProgress } from "@/components/app/generation-flow";
import { attemptLabel, failureMessage, type Job, useJobPolling } from "@/components/app/generation-status";
import { Notice } from "@/components/app/notice";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { api, errorMessage, type Jsonified } from "@/lib/api-client";
import { formatDate } from "@/lib/format";
import { creatorHref, shootingHref, viralCreateHref } from "@/lib/links";
import { encodeQrSvg } from "@/lib/qr-matrix";
import { useRequestKey } from "@/lib/request-key";
import { formatCompact, viralDuration, viralTypeLabel } from "@/lib/viral";

type Post = Jsonified<ViralPostView>;
type CollectResult = Jsonified<ViralPostPhoneCollectResult>;

/** 拆解的七个核心维度：前六项是原帖拆解，最后一项是结合我方产品事实的改编建议。 */
const BREAKDOWN_FIELDS = [
  ["hook", "开头钩子", "前 3 秒靠什么画面或文案让人停下来"],
  ["structure", "内容结构", "怎么切入、怎么展开、怎么收尾引导"],
  ["rhythm", "文案与剪辑节奏", "句子长短、镜头切换频率、何时抛出重点"],
  ["visual", "画面与镜头", "构图、色调、人物/产品出镜方式、花字排版"],
  ["bgm", "配乐与音效", "音乐情绪、卡点节奏与人声配合"],
  ["note", "可借鉴之处", "这条爆款最值得我们借用的机制"],
  ["suggestion", "我方产品改编建议", "结合我方生效产品事实的具体拍法与写法建议"],
] as const;

type BreakdownField = (typeof BREAKDOWN_FIELDS)[number][0];

/** 运营人员下达评论分析指令的快捷预设：点一下即可填入并微调。 */
const COMMENT_INSTRUCTION_PRESETS = [
  {
    label: "提炼高频痛点与顾虑",
    instruction: "提炼评论区观众最集中的使用痛点、产品顾虑与真实槽点，并结合我方产品事实给出回应切入点",
  },
  {
    label: "挖掘求购问价与竞品对比",
    instruction: "重点看求购、问价、求链接与竞品对比评论，提炼高转化购买意向与打动点",
  },
  {
    label: "从高赞评论找 3 个反击选题",
    instruction: "从高赞评论与作者互动中挖掘争议点或情绪共鸣，衍生 3 个适合我方原创拍摄的选题",
  },
] as const;

const DEFAULT_COMMENT_INSTRUCTION = COMMENT_INSTRUCTION_PRESETS[0].instruction;

const COMMENT_BADGE_STYLE: Record<ViralCommentBadge, string> = {
  top_liked: "border-[#F6C88A] bg-[#FFF6E8] text-[#B54708]",
  buying_intent: "border-[#9AD7B8] bg-[#E8F7F0] text-[#146B49]",
  high_relevance: "border-[#B4D2FA] bg-[#EAF3FF] text-[#165BD5]",
  author_reply: "border-[#CFD9E6] bg-[#F0F4FA] text-[#284469]",
};

function Count({ label, value }: { label: string; value: number | null }) {
  return (
    <div title={value === null ? undefined : value.toLocaleString("zh-CN")}>
      <span className="block text-xs text-muted-foreground">{label}</span>
      <span className="text-sm font-medium tabular-nums">{formatCompact(value)}</span>
    </div>
  );
}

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
    suggestion: breakdown?.suggestion ?? "",
  };
}

interface ViralPostDialogProps {
  post: Post;
  listHref: string;
  canBreakdown: boolean;
  canCreateShootingOrder?: boolean;
  canAiBreakdown?: boolean;
  pollLimitMs?: number;
  initialBreakdownJob?: Jsonified<GenerationJobView> | null;
  initialCommentInsightJob?: Jsonified<GenerationJobView> | null;
  canArchive: boolean;
}

export function ViralPostDialog({
  post,
  listHref,
  canBreakdown,
  canCreateShootingOrder = false,
  canAiBreakdown = false,
  pollLimitMs = 180_000,
  initialBreakdownJob = null,
  initialCommentInsightJob = null,
  canArchive,
}: ViralPostDialogProps) {
  const router = useRouter();
  const requestKey = useRequestKey();
  // 每次采集或重新发起评论洞察成功后递增轮次：断网重试保持同一 requestId 幂等，完成后再次点击则换新键执行新采集。
  const collectEpochRef = useRef(0);
  const insightEpochRef = useRef(0);
  const breakdownEpochRef = useRef(0);

  const video = post.media.find((item) => item.kind === "video") ?? null;
  const images = post.media.filter((item) => item.kind === "image");

  const [shownImage, setShownImage] = useState<string | null>(video ? null : (images[0]?.url ?? null));
  const [comments, setComments] = useState(post.comments);
  const [featuredComments, setFeaturedComments] = useState(post.featuredComments);
  const [importedCommentCount, setImportedCommentCount] = useState(post.importedCommentCount);
  const [commentInsight, setCommentInsight] = useState(post.commentInsight);
  const [commentInstruction, setCommentInstruction] = useState(post.commentInsight?.instruction ?? "");
  const [showQrFallback, setShowQrFallback] = useState(false);

  const [breakdown, setBreakdown] = useState(post.breakdown);
  const [form, setForm] = useState(() => formOf(post.breakdown));
  const [angles, setAngles] = useState<string[]>(() => post.breakdown?.suggestedAngles ?? []);
  const [focusNote, setFocusNote] = useState("");
  const [commentViewMode, setCommentViewMode] = useState<"featured" | "all">("featured");
  const [aiJob, setAiJob] = useState<Job | null>(initialBreakdownJob);
  const [insightJob, setInsightJob] = useState<Job | null>(initialCommentInsightJob);
  const [editing, setEditing] = useState(false);
  const [pending, setPending] = useState<
    | "save"
    | "archive"
    | "ai"
    | "retry"
    | "collect"
    | "collect-and-insight"
    | "insight"
    | "retry-insight"
    | "shooting-order"
    | null
  >(null);
  const [error, setError] = useState<string | null>(null);

  const qrTarget = post.phoneDirect.qrTargetUrl || post.phoneDirect.webUrl || "";
  const qrSvg = useMemo(() => (showQrFallback ? encodeQrSvg(qrTarget) : null), [showQrFallback, qrTarget]);

  const onAiProgress = useCallback(
    (latest: Job) => {
      setAiJob(latest);
      if (inProgress(latest)) return;
      if (latest.status === "succeeded" && latest.viralBreakdown) {
        const out = latest.viralBreakdown;
        const nextBreakdown: NonNullable<Post["breakdown"]> = {
          hook: out.hook,
          structure: out.structure,
          rhythm: out.rhythm,
          visual: out.visual,
          bgm: out.bgm,
          note: out.note,
          suggestion: out.suggestion,
          suggestedAngles: out.suggestedAngles,
          analyzedByModel: latest.model ?? "gemini-4-hydrogen-medium",
          updatedAt: latest.finishedAt ?? new Date().toISOString(),
        };
        setBreakdown(nextBreakdown);
        setForm(formOf(nextBreakdown));
        setAngles(out.suggestedAngles);
        setEditing(false);
        setAiJob(null);
        toast.success("Hydrogen 已完成视频与文案拆解，并保存了改编建议");
        router.refresh();
      }
    },
    [router],
  );

  const onInsightProgress = useCallback(
    (latest: Job) => {
      setInsightJob(latest);
      if (inProgress(latest)) return;
      if (latest.status === "succeeded" && latest.viralCommentInsight) {
        setCommentInsight(latest.viralCommentInsight);
        setInsightJob(null);
        toast.success("Hydrogen 已按你的指令完成评论区洞察");
        router.refresh();
      }
    },
    [router],
  );

  const aiExpired = useJobPolling(aiJob, onAiProgress, pollLimitMs);
  const insightExpired = useJobPolling(insightJob, onInsightProgress, pollLimitMs);
  const aiRunning = inProgress(aiJob) || pending === "ai";
  const collectingOnPhone = pending === "collect" || pending === "collect-and-insight";
  const insightRunning = inProgress(insightJob) || pending === "insight" || pending === "collect-and-insight";

  function close() {
    router.replace(listHref, { scroll: false });
  }

  async function runPhoneCommentCollection(): Promise<number> {
    const payload = { kind: "phone-collect", postId: post.id, epoch: collectEpochRef.current };
    const result = await api<CollectResult>(`/api/v1/viral/posts/${post.id}/comments/collect`, {
      method: "POST",
      body: JSON.stringify({ requestId: requestKey(payload), screens: 3 }),
    });
    collectEpochRef.current += 1;
    setComments(result.post.comments);
    setFeaturedComments(result.post.featuredComments);
    setImportedCommentCount(result.post.importedCommentCount);
    router.refresh();
    return result.post.importedCommentCount;
  }

  async function collectCommentsOnPhoneOnly() {
    if (pending || inProgress(insightJob)) return;
    setPending("collect");
    setError(null);
    try {
      const total = await runPhoneCommentCollection();
      if (total > 0) {
        toast.success(`手机已自动采集并回传该帖 ${total} 条真实评论`);
      } else {
        toast.warning("手机已打开该帖，但暂未读到可公开显示的评论（可能该帖无评论或评论区受限）");
      }
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      setPending(null);
    }
  }

  async function collectOrAnalyzeComments(collectOnPhoneFirst: boolean) {
    if (pending || inProgress(insightJob)) return;
    const effectiveInstruction = commentInstruction.trim() || DEFAULT_COMMENT_INSTRUCTION;
    setPending(collectOnPhoneFirst ? "collect-and-insight" : "insight");
    setError(null);
    try {
      let currentCount = importedCommentCount;
      if (collectOnPhoneFirst) {
        currentCount = await runPhoneCommentCollection();
      }
      if (currentCount === 0) {
        toast.warning("该帖当前没有采集到评论内容，暂不发起 AI 分析（未扣配额）");
        return;
      }
      if (!commentInstruction.trim()) {
        setCommentInstruction(effectiveInstruction);
      }
      const input = {
        postId: post.id,
        instruction: effectiveInstruction,
      };
      const requestId = requestKey({ ...input, count: currentCount, epoch: insightEpochRef.current });
      const created = await api<Job>("/api/v1/generations/viral-comment-insights", {
        method: "POST",
        body: JSON.stringify({ requestId, ...input }),
      });
      insightEpochRef.current += 1;
      setInsightJob(created);
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      setPending(null);
    }
  }

  async function retryCommentInsight() {
    if (pending || !insightJob) return;
    setPending("retry-insight");
    setError(null);
    try {
      const requeued = await api<Job>(`/api/v1/generations/${insightJob.id}/retry`, { method: "POST" });
      setInsightJob(requeued);
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      setPending(null);
    }
  }

  async function startHydrogenBreakdown() {
    if (pending || aiRunning) return;
    const trimmedFocus = focusNote.trim();
    const input = { postId: post.id, ...(trimmedFocus ? { focusNote: trimmedFocus } : {}) };
    setPending("ai");
    setError(null);
    try {
      const requestId = requestKey({ ...input, epoch: breakdownEpochRef.current });
      const created = await api<Job>("/api/v1/generations/viral-breakdowns", {
        method: "POST",
        body: JSON.stringify({ requestId, ...input }),
      });
      breakdownEpochRef.current += 1;
      setAiJob(created);
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      setPending(null);
    }
  }

  async function retryHydrogenBreakdown() {
    if (pending || !aiJob) return;
    setPending("retry");
    setError(null);
    try {
      const requeued = await api<Job>(`/api/v1/generations/${aiJob.id}/retry`, { method: "POST" });
      setAiJob(requeued);
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      setPending(null);
    }
  }

  async function saveBreakdown() {
    if (pending) return;
    const input = {
      ...(Object.fromEntries(BREAKDOWN_FIELDS.map(([field]) => [field, form[field].trim()])) as Record<
        BreakdownField,
        string
      >),
      suggestedAngles: angles.map((a) => a.trim()).filter(Boolean),
    };
    setPending("save");
    setError(null);
    try {
      const saved = await api<Post>(`/api/v1/viral/posts/${post.id}/breakdown`, {
        method: "PUT",
        body: JSON.stringify(input),
      });
      setBreakdown(saved.breakdown);
      setAngles(saved.breakdown?.suggestedAngles ?? []);
      setEditing(false);
      toast.success(saved.breakdown ? "拆解与改编建议已保存" : "拆解已清空");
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

  async function createShootingOrderFromPost() {
    if (pending) return;
    setPending("shooting-order");
    setError(null);
    try {
      const requestId = requestKey({
        kind: "create-shooting-order",
        viralPostId: post.id,
        focusNote: focusNote.trim(),
      });
      const order = await api<Jsonified<ShootingOrderDetailView>>("/api/v1/shooting-orders", {
        method: "POST",
        body: JSON.stringify({
          requestId,
          viralPostId: post.id,
          focusNote: focusNote.trim(),
        }),
      });
      toast.success(`已按秒级镜头拆出拍摄单（共 ${order.shots.length} 镜）`);
      router.push(shootingHref(order.id));
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      setPending(null);
    }
  }

  const permalink = isHttpUrl(post.permalink) ? post.permalink : post.phoneDirect.webUrl;
  const rankText = post.hotRank !== null ? ` · 榜单第 ${post.hotRank} 名` : post.hot ? " · 爆款" : "";
  const isVideoPost = post.postType === "VIDEO" || video !== null;
  const displayedComments =
    commentViewMode === "featured" && featuredComments.length > 0 ? featuredComments : comments;

  return (
    <AppDialog
      open
      onOpenChange={(next) => {
        if (!next) close();
      }}
      title={post.mediaOnly ? "只有下载好的文件" : `@${post.ownerUsername} 的帖子`}
      className="sm:max-w-[1060px]"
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
          {canCreateShootingOrder ? (
            <Button
              variant="outline"
              onClick={createShootingOrderFromPost}
              disabled={pending !== null}
              className="border-[#1677FF] text-[#095DC2] hover:bg-[#EAF3FF]"
            >
              {pending === "shooting-order" ? "正在拆解镜头…" : "✂ 一键剪同款（拆拍摄单）"}
            </Button>
          ) : null}
          <Button
            variant="outline"
            render={<Link href={viralCreateHref(post.id, { format: "image_post" })} />}
            nativeButton={false}
          >
            参考写图文帖
          </Button>
          <Button
            render={<Link href={viralCreateHref(post.id, { format: "short_video" })} />}
            nativeButton={false}
          >
            {isVideoPost ? "参考生成短视频文案与成片" : "参考做短视频"}
          </Button>
        </>
      }
    >
      <div className="grid gap-5 sm:grid-cols-[minmax(0,5fr)_minmax(0,6.5fr)]">
        <div className="flex min-w-0 flex-col gap-2">
          {shownImage ? (
            // biome-ignore lint/performance/noImgElement: 素材图来自本站，尺寸不固定
            <img
              src={shownImage}
              alt={post.caption || "帖子图片"}
              className="max-h-[62vh] w-full rounded-md bg-[#0E1A2B] object-contain"
            />
          ) : video ? (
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
              <p>
                Hydrogen 仍可先拆解文案结构；在采集工具（instaHub）下载视频并重新导入后，Hydrogen
                即可直接看视频画面与镜头节奏。
              </p>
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
              {post.creatorFollowers !== null ? ` · 作者粉丝 ${formatCompact(post.creatorFollowers)}` : ""}
            </p>
            {post.isLowFollowerViral || post.hasCommerceCta ? (
              <div className="mt-1.5 flex flex-wrap gap-1.5">
                {post.isLowFollowerViral ? (
                  <Badge className="bg-[#FFF4EC] text-[#B93800]">
                    🔥 低粉爆款{post.lowFollowerRatio ? ` ${post.lowFollowerRatio}x` : ""}
                  </Badge>
                ) : null}
                {post.commerceCtaSignals.map((sig) => (
                  <Badge key={sig} className="bg-[#E8F7F0] text-[#146B49]">
                    🛒 {sig}
                  </Badge>
                ))}
              </div>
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

          <div className="max-h-32 overflow-y-auto rounded-md border border-[#E3EAF3] p-3">
            <p className="text-sm leading-relaxed whitespace-pre-wrap break-words">
              {post.caption || "（没有文案）"}
            </p>
          </div>

          <section
            aria-label="评论区高赞与强相关洞察"
            className="flex flex-col gap-2.5 rounded-lg border border-[#DCE6F4] bg-[#FAFBFD] p-3"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="text-sm font-bold text-[#182D4B]">评论区高赞与强相关洞察</h3>
                <span
                  className={cn(
                    "rounded-full px-2 py-0.5 text-xs font-medium tabular-nums",
                    importedCommentCount > 0 ? "bg-[#EAF3FF] text-[#165BD5]" : "bg-[#FFF3E0] text-[#B54708]",
                  )}
                >
                  {importedCommentCount > 0 ? `已采 ${importedCommentCount} 条` : "暂未采集评论"}
                </span>
                {post.commentCount !== null ? (
                  <span className="text-xs text-muted-foreground tabular-nums">
                    （平台显示共 {formatCompact(post.commentCount)} 条）
                  </span>
                ) : null}
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                {canBreakdown ? (
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={collectCommentsOnPhoneOnly}
                    disabled={pending !== null || inProgress(insightJob)}
                  >
                    {pending === "collect"
                      ? "手机正在采集评论…"
                      : importedCommentCount > 0
                        ? "📱 手机补采最新评论"
                        : "📱 仅手机采集评论"}
                  </Button>
                ) : null}
                {qrTarget ? (
                  <button
                    type="button"
                    onClick={() => setShowQrFallback((current) => !current)}
                    className="rounded border border-[#D4E0F0] bg-white px-2 py-1 text-xs text-[#516582] hover:border-[#1677FF] hover:text-[#165BD5]"
                  >
                    {showQrFallback ? "收起二维码" : "扫码在手机看"}
                  </button>
                ) : null}
                {comments.length > featuredComments.length && featuredComments.length > 0 ? (
                  <div className="flex items-center gap-1 rounded-md border border-[#D4E0F0] bg-white p-0.5 text-xs">
                    <button
                      type="button"
                      onClick={() => setCommentViewMode("featured")}
                      className={cn(
                        "rounded px-2 py-0.5 font-medium transition-colors",
                        commentViewMode === "featured"
                          ? "bg-[#1677FF] text-white"
                          : "text-[#516582] hover:text-foreground",
                      )}
                    >
                      精选 ({featuredComments.length})
                    </button>
                    <button
                      type="button"
                      onClick={() => setCommentViewMode("all")}
                      className={cn(
                        "rounded px-2 py-0.5 font-medium transition-colors",
                        commentViewMode === "all"
                          ? "bg-[#1677FF] text-white"
                          : "text-[#516582] hover:text-foreground",
                      )}
                    >
                      全部 ({comments.length})
                    </button>
                  </div>
                ) : null}
              </div>
            </div>

            {showQrFallback && qrSvg ? (
              <div className="flex items-center gap-3 rounded-md border border-[#D8E5F7] bg-white p-2.5 text-xs">
                <svg
                  viewBox={`0 0 ${qrSvg.size} ${qrSvg.size}`}
                  role="img"
                  aria-label="手机扫码打开原帖二维码"
                  className="size-20 shrink-0 text-[#0E1A2B]"
                  shapeRendering="crispEdges"
                >
                  <rect width={qrSvg.size} height={qrSvg.size} fill="#FFFFFF" />
                  <path d={qrSvg.pathD} fill="currentColor" />
                </svg>
                <div className="min-w-0 flex-1">
                  <p className="font-medium text-[#182D4B]">未接 USB 线时可用手机相机扫码直达原帖</p>
                  <p className="mt-0.5 truncate font-mono text-[11px] text-muted-foreground">{qrTarget}</p>
                </div>
              </div>
            ) : null}

            {canAiBreakdown ? (
              <div className="flex flex-col gap-2 rounded-md border border-[#D7E5F8] bg-white p-2.5">
                <div className="flex flex-wrap items-center justify-between gap-1.5">
                  <span className="text-xs font-bold text-[#182D4B]">
                    {importedCommentCount === 0
                      ? "该帖尚未采集评论：输入指令后点右侧按钮，自动在手机打开评论区采集并交给 Hydrogen 分析"
                      : "下达指令让 Hydrogen 分析评论区"}
                  </span>
                  <div className="flex flex-wrap gap-1">
                    {COMMENT_INSTRUCTION_PRESETS.map((preset) => (
                      <button
                        key={preset.label}
                        type="button"
                        disabled={insightRunning}
                        onClick={() => setCommentInstruction(preset.instruction)}
                        className="rounded-full border border-[#D3E2F7] bg-[#F5F9FF] px-2 py-0.5 text-[11px] text-[#165BD5] hover:border-[#1677FF] disabled:opacity-50"
                      >
                        {preset.label}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <Input
                    value={commentInstruction}
                    maxLength={300}
                    disabled={insightRunning}
                    placeholder="输入你想让 Hydrogen 在评论里看什么（如：看大家对续航、指示灯、价格都在问什么）"
                    onChange={(event) => setCommentInstruction(event.target.value)}
                    className="h-8 min-w-[220px] flex-1 text-xs"
                  />
                  <Button
                    size="sm"
                    onClick={() => collectOrAnalyzeComments(importedCommentCount === 0)}
                    disabled={insightRunning || pending !== null}
                  >
                    {pending === "collect-and-insight"
                      ? "正在手机采评并提交分析…"
                      : inProgress(insightJob) || pending === "insight"
                        ? "Hydrogen 正在看评论…"
                        : importedCommentCount === 0
                          ? "📱 一键手机采评并让 Hydrogen 分析"
                          : commentInsight
                            ? "按新指令重新看评论"
                            : "让 Hydrogen 按指令看评论"}
                  </Button>
                </div>

                {collectingOnPhone ? (
                  <p className="text-xs text-[#165BD5]">
                    正在唤醒已连接的手机自动打开该帖、展开并下滑评论区回传（约 15~25 秒，请保持手机亮屏解锁）…
                  </p>
                ) : null}

                {inProgress(insightJob) && insightJob ? (
                  <p className="text-xs text-[#165BD5]">
                    {attemptLabel(insightJob)} · Hydrogen 正在阅读已采评论并按你的指令结合产品事实提炼洞察…
                    {insightExpired ? "（耗时较长仍在后台处理，可先关闭弹窗，完成后自动写入）" : ""}
                  </p>
                ) : null}

                {insightJob?.status === "failed" ? (
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded bg-[#FFF2F0] px-2.5 py-1.5 text-xs text-[#8E302A]">
                    <span>{failureMessage(insightJob)}</span>
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={retryCommentInsight}
                      disabled={pending !== null}
                    >
                      {pending === "retry-insight" ? "重试中…" : "用原指令重试"}
                    </Button>
                  </div>
                ) : null}
              </div>
            ) : null}

            {commentInsight ? (
              <div className="flex flex-col gap-2.5 rounded-md border border-[#B8D4F8] bg-[#EFF6FF] p-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-xs font-bold text-[#114B8F]">Hydrogen 评论区深度洞察</span>
                    <Badge variant="outline" className="border-[#9DBCE3] bg-white text-[11px] text-[#165BD5]">
                      {commentInsight.model}
                    </Badge>
                  </div>
                  <span className="text-[11px] text-[#516582]">指令：{commentInsight.instruction}</span>
                </div>

                <div className="rounded border border-[#D4E4FA] bg-white p-2.5">
                  <p className="text-xs font-bold text-[#182D4B]">针对指令的核心结论</p>
                  <p className="mt-1 text-[13px] leading-relaxed whitespace-pre-wrap text-foreground">
                    {commentInsight.answer}
                  </p>
                </div>

                {commentInsight.painPoints.length > 0 || commentInsight.buyingSignals.length > 0 ? (
                  <div className="grid gap-2 sm:grid-cols-2">
                    {commentInsight.painPoints.length > 0 ? (
                      <div className="rounded border border-[#E0EAF8] bg-white p-2">
                        <p className="text-xs font-bold text-[#9A3B12]">真实痛点与产品顾虑</p>
                        <ul className="mt-1 flex list-disc flex-col gap-1 pl-4 text-xs leading-snug text-[#182D4B]">
                          {commentInsight.painPoints.map((point) => (
                            <li key={point}>{point}</li>
                          ))}
                        </ul>
                      </div>
                    ) : null}
                    {commentInsight.buyingSignals.length > 0 ? (
                      <div className="rounded border border-[#E0EAF8] bg-white p-2">
                        <p className="text-xs font-bold text-[#146B49]">购买意向与高转化信号</p>
                        <ul className="mt-1 flex list-disc flex-col gap-1 pl-4 text-xs leading-snug text-[#182D4B]">
                          {commentInsight.buyingSignals.map((signal) => (
                            <li key={signal}>{signal}</li>
                          ))}
                        </ul>
                      </div>
                    ) : null}
                  </div>
                ) : null}

                {commentInsight.contentIdeas.length > 0 ? (
                  <div className="flex flex-col gap-1.5">
                    <p className="text-xs font-bold text-[#284469]">评论衍生原创选题（点击直接带入创作）：</p>
                    <ul className="flex flex-col gap-1.5">
                      {commentInsight.contentIdeas.map((idea, idx) => (
                        <li
                          key={idea}
                          className="flex flex-col gap-1.5 rounded border border-[#D5E3F6] bg-white p-2"
                        >
                          <p className="text-xs leading-snug text-[#182D4B]">
                            <strong className="mr-1 text-[#165BD5]">选题 {idx + 1}：</strong>
                            {idea}
                          </p>
                          <div className="flex flex-wrap gap-1.5">
                            <Button
                              size="sm"
                              variant="outline"
                              render={
                                <Link
                                  href={viralCreateHref(post.id, {
                                    insightIdea: idx,
                                    format: "image_post",
                                  })}
                                />
                              }
                              nativeButton={false}
                            >
                              去写图文帖 →
                            </Button>
                            <Button
                              size="sm"
                              render={
                                <Link
                                  href={viralCreateHref(post.id, {
                                    insightIdea: idx,
                                    format: "short_video",
                                  })}
                                />
                              }
                              nativeButton={false}
                            >
                              生成短视频文案与分镜 →
                            </Button>
                          </div>
                        </li>
                      ))}
                    </ul>
                  </div>
                ) : null}
              </div>
            ) : null}

            {importedCommentCount > 0 ? (
              <ul className="flex max-h-56 flex-col gap-2 overflow-y-auto pr-1">
                {displayedComments.map((comment) => (
                  <li
                    key={comment.id}
                    className="flex flex-col gap-1 rounded-md border border-[#E5ECF6] bg-white p-2.5"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-1.5 text-xs">
                      <div className="flex flex-wrap items-center gap-1.5">
                        {comment.badges.map((badge) => (
                          <span
                            key={badge}
                            className={cn(
                              "rounded border px-1.5 py-0.2 text-[11px] font-medium",
                              COMMENT_BADGE_STYLE[badge],
                            )}
                          >
                            {VIRAL_COMMENT_BADGE_LABELS[badge]}
                          </span>
                        ))}
                        <span className="font-semibold text-[#182D4B]">
                          @{comment.authorUsername || "匿名用户"}
                        </span>
                        {comment.ipLocation ? (
                          <span className="text-[#6B7E99]">· {comment.ipLocation}</span>
                        ) : null}
                        {comment.commentedAt ? (
                          <span className="text-[#6B7E99]">· {formatDate(comment.commentedAt)}</span>
                        ) : null}
                      </div>
                      <div className="flex items-center gap-2 text-[#516582] tabular-nums">
                        {comment.likeCount !== null ? (
                          <span>赞 {formatCompact(comment.likeCount)}</span>
                        ) : null}
                        {comment.replyCount !== null && comment.replyCount > 0 ? (
                          <span>回复 {formatCompact(comment.replyCount)}</span>
                        ) : null}
                      </div>
                    </div>

                    {comment.replyToUsername ? (
                      <p className="rounded bg-[#F5F8FC] px-2 py-1 text-xs text-[#516582]">
                        ↳ 回复 @{comment.replyToUsername}
                        {comment.replyToText ? `：“${comment.replyToText}”` : ""}
                      </p>
                    ) : null}

                    <p className="text-[13px] leading-snug whitespace-pre-wrap break-words text-foreground">
                      {comment.text}
                    </p>

                    <div className="mt-0.5 flex justify-end">
                      <Link
                        href={viralCreateHref(post.id, {
                          comment: comment.id,
                          format: isVideoPost ? "short_video" : "image_post",
                        })}
                        className="text-xs font-medium text-[#165BD5] hover:underline"
                      >
                        回应此评论去创作 →
                      </Link>
                    </div>
                  </li>
                ))}
              </ul>
            ) : !canAiBreakdown ? (
              <p className="text-xs text-muted-foreground">该帖暂未采集评论。</p>
            ) : null}
          </section>

          {canBreakdown ? (
            <section
              aria-label="Hydrogen 智能拆解与我的笔记"
              className="flex flex-col gap-3 rounded-lg border border-[#D5E4FA] bg-[#F8FBFF] p-3.5"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <h3 className="text-sm font-bold text-[#182D4B]">Hydrogen 智能拆解与改编建议</h3>
                  {breakdown?.analyzedByModel ? (
                    <Badge variant="outline" className="border-[#9DBCE3] bg-white text-xs text-[#165BD5]">
                      {breakdown.analyzedByModel}
                    </Badge>
                  ) : null}
                </div>
                {!editing ? (
                  <Button variant="outline" size="sm" onClick={() => setEditing(true)} disabled={aiRunning}>
                    {breakdown ? "手工微调拆解" : "手工写拆解"}
                  </Button>
                ) : null}
              </div>

              {canAiBreakdown && !editing ? (
                <div className="flex flex-col gap-2 rounded-md border border-[#E1ECFB] bg-white p-2.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <Input
                      value={focusNote}
                      maxLength={200}
                      disabled={aiRunning}
                      placeholder={
                        video
                          ? "可选：让 Hydrogen 重点看什么？（如：前 3 秒画面钩子、转场节奏、痛点切入）"
                          : "可选：让 Hydrogen 重点拆什么？（如：痛点钩子、情绪共鸣、评论引导）"
                      }
                      onChange={(e) => setFocusNote(e.target.value)}
                      className="h-8 min-w-[220px] flex-1 text-xs"
                    />
                    <Button
                      size="sm"
                      onClick={startHydrogenBreakdown}
                      disabled={aiRunning || pending !== null}
                    >
                      {aiRunning
                        ? "Hydrogen 正在拆解…"
                        : breakdown
                          ? "重新用 Hydrogen 拆解"
                          : video
                            ? "用 Hydrogen 拆解视频与文案"
                            : "用 Hydrogen 拆解文案与打法"}
                    </Button>
                  </div>
                  {aiRunning && aiJob ? (
                    <p className="text-xs text-[#165BD5]">
                      {attemptLabel(aiJob)} · Hydrogen 正在读取{video ? "视频画面、关键帧与" : ""}
                      文案并匹配我方产品事实…
                      {aiExpired ? "（耗时较长仍在后台处理，可先关闭弹窗，完成后自动写入）" : ""}
                    </p>
                  ) : null}
                  {aiJob?.status === "failed" ? (
                    <div className="flex flex-wrap items-center justify-between gap-2 rounded bg-[#FFF2F0] px-2.5 py-1.5 text-xs text-[#8E302A]">
                      <span>{failureMessage(aiJob)}</span>
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={retryHydrogenBreakdown}
                        disabled={pending !== null}
                      >
                        {pending === "retry" ? "重试中…" : "用原请求重试"}
                      </Button>
                    </div>
                  ) : null}
                </div>
              ) : null}

              {!editing ? (
                breakdown ? (
                  <div className="flex flex-col gap-3">
                    <dl className="grid gap-1.5 text-sm sm:grid-cols-2">
                      {BREAKDOWN_FIELDS.filter(([field]) => field !== "suggestion" && breakdown[field]).map(
                        ([field, label]) => (
                          <div key={field} className="rounded border border-[#E8EFF8] bg-white p-2">
                            <dt className="text-xs font-bold text-[#284469]">{label}</dt>
                            <dd className="mt-0.5 text-[13px] leading-snug whitespace-pre-wrap break-words text-foreground">
                              {breakdown[field]}
                            </dd>
                          </div>
                        ),
                      )}
                    </dl>

                    {breakdown.suggestion ? (
                      <div className="rounded-md border border-[#B8D4F8] bg-[#EDF5FF] p-2.5">
                        <p className="text-xs font-bold text-[#1157A3]">我方产品改编建议</p>
                        <p className="mt-1 text-[13px] leading-relaxed whitespace-pre-wrap text-[#182D4B]">
                          {breakdown.suggestion}
                        </p>
                      </div>
                    ) : null}

                    {breakdown.suggestedAngles.length > 0 ? (
                      <div className="flex flex-col gap-1.5">
                        <p className="text-xs font-bold text-[#284469]">
                          Hydrogen 推荐原创切入角度（点击直接带入创作）：
                        </p>
                        <ul className="flex flex-col gap-2">
                          {breakdown.suggestedAngles.map((angle, idx) => (
                            <li
                              key={angle}
                              className="flex flex-col gap-1.5 rounded-md border border-[#DCE7F5] bg-white p-2.5"
                            >
                              <p className="text-[13px] leading-snug text-[#182D4B]">
                                <strong className="mr-1 text-[#165BD5]">角度 {idx + 1}：</strong>
                                {angle}
                              </p>
                              <div className="flex flex-wrap gap-2">
                                <Button
                                  size="sm"
                                  variant="outline"
                                  render={
                                    <Link
                                      href={viralCreateHref(post.id, { angle: idx, format: "image_post" })}
                                    />
                                  }
                                  nativeButton={false}
                                >
                                  去写图文帖 →
                                </Button>
                                <Button
                                  size="sm"
                                  render={
                                    <Link
                                      href={viralCreateHref(post.id, { angle: idx, format: "short_video" })}
                                    />
                                  }
                                  nativeButton={false}
                                >
                                  生成短视频文案与分镜 →
                                </Button>
                              </div>
                            </li>
                          ))}
                        </ul>
                      </div>
                    ) : null}
                  </div>
                ) : (
                  <p className="text-xs text-muted-foreground">
                    点击上方“用 Hydrogen 拆解”，自动分析{video ? "视频前 3 秒钩子、镜头节奏与" : ""}
                    文案结构，并结合我方产品事实给出原创改编建议与可直接开写的切入点（拆解记录仅你本人可见）。
                  </p>
                )
              ) : (
                <>
                  <div className="grid gap-2 sm:grid-cols-2">
                    {BREAKDOWN_FIELDS.map(([field, label, hint]) => (
                      <div
                        key={field}
                        className={
                          field === "suggestion" ? "flex flex-col gap-1 sm:col-span-2" : "flex flex-col gap-1"
                        }
                      >
                        <label htmlFor={`breakdown-${field}`} className="text-xs font-bold text-[#284469]">
                          {label}
                        </label>
                        <Textarea
                          id={`breakdown-${field}`}
                          rows={field === "suggestion" ? 3 : 2}
                          maxLength={field === "suggestion" ? 1000 : 500}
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
                      onClick={() => {
                        setForm(formOf(breakdown));
                        setEditing(false);
                      }}
                      disabled={pending !== null}
                    >
                      取消
                    </Button>
                    <span className="self-center text-xs text-muted-foreground">
                      全部留空等于清掉这份拆解（已保存的评论区洞察仍会保留）。
                    </span>
                  </div>
                </>
              )}
            </section>
          ) : null}

          <Notice>
            爆款是别人发布的内容，只作选题与节奏参考：不要照搬原文，也不要把这里的图片、视频当成素材发布；“生成短视频”只会使用我方品牌资产库里的已授权产品素材，成稿照常需由你确认后才发布。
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
