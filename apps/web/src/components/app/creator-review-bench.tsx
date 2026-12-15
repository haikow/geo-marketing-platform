"use client";

// 猿叔同款「达人极速审核台」：
// 左侧 12 宫格封面视觉预审 + 垂类场景标签 + 预估通过分；
// 右侧粉丝/中位数核心指标 + 近 12 帖流量波动柱状图（<1000 低流异常标红 + 中位数虚线） + AI 个性化破冰草稿；
// 支持键盘快捷键 [A] 通过认领建草稿 / [D] 不通过记录拒因 / [S] 待定跳过 / [1-6] 切换拒因标签。

import type { CreatorTriageResult, CreatorView } from "@geo-platform/core";
import {
  CREATOR_REJECTION_REASON_LABELS,
  type CreatorRejectionReason,
  creatorRejectionReasons,
  VIRAL_PLATFORM_LABELS,
} from "@geo-platform/shared";
import { cn } from "cn";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { Panel } from "@/components/app/panel";
import { creatorPill } from "@/components/app/status-pill";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { api, errorMessage, type Jsonified } from "@/lib/api-client";
import { creatorHref, viralHref } from "@/lib/links";
import { useRequestKey } from "@/lib/request-key";
import { formatCompact } from "@/lib/viral";

type Creator = Jsonified<CreatorView>;

function buildClientComposeLinks(email: string, username: string, draft: string) {
  const clean = email.trim();
  if (!clean?.includes("@")) {
    return { mailtoUrl: null, gmailComposeUrl: null };
  }
  const isCn = /[\u4e00-\u9fa5]/.test(draft);
  const subject = isCn
    ? `AIGUTTA 智能穿戴硬件体验合作邀约 × @${username}`
    : `Collab Inquiry: AIGUTTA Wearable Pendant × @${username}`;
  return {
    mailtoUrl: `mailto:${encodeURIComponent(clean)}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(draft)}`,
    gmailComposeUrl: `https://mail.google.com/mail/?view=cm&fs=1&to=${encodeURIComponent(clean)}&su=${encodeURIComponent(subject)}&body=${encodeURIComponent(draft)}`,
  };
}

export function CreatorReviewBench({ creators, canWrite }: { creators: Creator[]; canWrite: boolean }) {
  const router = useRouter();
  const requestKey = useRequestKey();
  const epochRef = useRef(0);

  const [queue, setQueue] = useState<Creator[]>(creators);
  const [index, setIndex] = useState(0);
  const [reason, setReason] = useState<CreatorRejectionReason>("low_metrics");
  const [pending, setPending] = useState<"approve" | "decline" | "defer" | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setQueue(creators);
    setIndex((prev) => (creators.length === 0 ? 0 : Math.min(prev, creators.length - 1)));
  }, [creators]);

  const current = queue[index] ?? null;

  const [contact, setContact] = useState("");
  const [draft, setDraft] = useState("");

  useEffect(() => {
    if (!current) return;
    setContact(current.contact ?? current.extractedEmail ?? "");
    setDraft(current.outreachDraft ?? current.suggestedIcebreaker);
    if (current.isLikelyBrandAccount) {
      setReason("brand_account");
    } else if (
      current.recentPostMetrics.length >= 3 &&
      current.lowTrafficPostCount > current.recentPostMetrics.length / 2
    ) {
      setReason("low_metrics");
    } else if (current.lowTrafficPostCount >= 2) {
      setReason("unstable_traffic");
    } else {
      setReason("style_mismatch");
    }
    setError(null);
  }, [current]);

  const composeLinks = useMemo(
    () => (current ? buildClientComposeLinks(contact, current.username, draft) : null),
    [contact, current, draft],
  );

  const advanceOrRemove = useCallback(
    (creatorId: string, remove: boolean) => {
      if (remove) {
        setQueue((prev) => {
          const next = prev.filter((item) => item.id !== creatorId);
          setIndex((curIdx) => (next.length === 0 ? 0 : Math.min(curIdx, next.length - 1)));
          return next;
        });
      } else {
        setIndex((curIdx) => (queue.length <= 1 ? 0 : (curIdx + 1) % queue.length));
      }
      router.refresh();
    },
    [queue.length, router],
  );

  const runTriage = useCallback(
    async (decision: "approve" | "decline" | "defer") => {
      if (!current || !canWrite || pending) return;
      setPending(decision);
      setError(null);
      try {
        const requestId = requestKey({
          kind: "creator-triage",
          creatorId: current.id,
          decision,
          reason: decision === "decline" ? reason : null,
          epoch: epochRef.current,
        });
        const res = await api<Jsonified<CreatorTriageResult>>(`/api/v1/creators/${current.id}/triage`, {
          method: "POST",
          body: JSON.stringify({
            requestId,
            decision,
            ...(decision === "decline" ? { rejectionReason: reason } : {}),
            ...(decision === "approve"
              ? {
                  outreachDraft: draft.trim(),
                  ...(contact.trim() ? { contact: contact.trim() } : {}),
                }
              : {}),
          }),
        });
        epochRef.current += 1;

        if (decision === "approve") {
          toast.success(
            res.gmailComposeUrl
              ? `已通过并认领 @${current.username}（破冰草稿与邮箱链接已就绪）`
              : `已通过并认领 @${current.username}（个性化破冰草稿已保存）`,
          );
          advanceOrRemove(current.id, true);
        } else if (decision === "decline") {
          toast.info(`已淘汰 @${current.username}（${CREATOR_REJECTION_REASON_LABELS[reason]}）`);
          advanceOrRemove(current.id, true);
        } else {
          toast("已暂缓跳过，切至下一位候选达人");
          advanceOrRemove(current.id, false);
        }
      } catch (failure) {
        setError(errorMessage(failure));
      } finally {
        setPending(null);
      }
    },
    [advanceOrRemove, canWrite, contact, current, draft, pending, reason, requestKey],
  );

  useEffect(() => {
    if (!canWrite || !current) return;
    function onKeyDown(e: KeyboardEvent) {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable)
      ) {
        return;
      }
      const key = e.key.toLowerCase();
      if (key === "a") {
        e.preventDefault();
        void runTriage("approve");
      } else if (key === "d") {
        e.preventDefault();
        void runTriage("decline");
      } else if (key === "s") {
        e.preventDefault();
        void runTriage("defer");
      } else if (key === "arrowleft") {
        e.preventDefault();
        setIndex((i) => (i > 0 ? i - 1 : i));
      } else if (key === "arrowright") {
        e.preventDefault();
        setIndex((i) => (i + 1 < queue.length ? i + 1 : i));
      } else if (key >= "1" && key <= "6") {
        const picked = creatorRejectionReasons[Number(key) - 1];
        if (picked) {
          e.preventDefault();
          setReason(picked);
        }
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [canWrite, current, queue.length, runTriage]);

  if (!current) {
    return (
      <Panel title="达人极速审核台">
        <div className="py-12 text-center text-sm text-muted-foreground">
          当前筛选队列里的候选达人已经全部审完。可切换顶部状态卡或导入新一轮爆款帖子补充候选池。
        </div>
      </Panel>
    );
  }

  const points = current.recentPostMetrics;
  const maxBar = Math.max(1, ...points.map((p) => p.metricValue));
  const primaryMedian = points[0]?.metricKind === "play" ? current.medianPlayCount : current.medianLikeCount;
  const medianPct =
    primaryMedian !== null && maxBar > 0 ? Math.min(96, Math.max(8, (primaryMedian / maxBar) * 100)) : null;

  return (
    <Panel>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3 border-b border-[#E6EEF8] pb-3">
        <div className="flex flex-wrap items-center gap-2">
          <span className="rounded bg-[#0F2747] px-2.5 py-1 text-xs font-bold text-white tabular-nums">
            审核队列 {index + 1} / {queue.length}
          </span>
          <span className="text-xs text-muted-foreground">
            快捷键：<kbd className="rounded border px-1.5 py-0.5 text-[11px]">A</kbd> 通过认领 ·{" "}
            <kbd className="rounded border px-1.5 py-0.5 text-[11px]">D</kbd> 不通过 ·{" "}
            <kbd className="rounded border px-1.5 py-0.5 text-[11px]">S</kbd> 待定 ·{" "}
            <kbd className="rounded border px-1.5 py-0.5 text-[11px]">1-6</kbd> 选拒因
          </span>
        </div>
        <div className="flex items-center gap-2">
          <Button
            size="sm"
            variant="outline"
            disabled={index === 0 || pending !== null}
            onClick={() => setIndex((i) => Math.max(0, i - 1))}
          >
            ← 上一位
          </Button>
          <Button
            size="sm"
            variant="outline"
            disabled={index >= queue.length - 1 || pending !== null}
            onClick={() => setIndex((i) => Math.min(queue.length - 1, i + 1))}
          >
            下一位 →
          </Button>
        </div>
      </div>

      <div className="grid gap-5 lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)]">
        {/* 左侧：达人身份 + 场景标签 + 12 宫格近期作品视觉预审 */}
        <div className="flex flex-col gap-3">
          <div className="rounded-lg border border-[#DCE7F5] bg-[#F8FBFF] p-3.5">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <Link
                    href={creatorHref(current.id)}
                    className="text-lg font-bold text-[#182D4B] hover:underline"
                  >
                    {current.displayName || `@${current.username}`}
                  </Link>
                  {creatorPill(current.status)}
                </div>
                <p className="mt-0.5 text-xs text-[#516582]">
                  {VIRAL_PLATFORM_LABELS[current.platform]} · @{current.username}
                  {current.profileUrl ? (
                    <>
                      {" · "}
                      <a
                        href={current.profileUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-[#095DC2] hover:underline"
                      >
                        打开主页 ↗
                      </a>
                    </>
                  ) : null}
                </p>
              </div>

              <div className="flex flex-col items-end gap-1">
                <span
                  className={cn(
                    "rounded-full px-2.5 py-0.5 text-xs font-bold tabular-nums",
                    current.preScreenScore >= 70
                      ? "bg-[#E8F7F0] text-[#146B49]"
                      : current.preScreenScore >= 48
                        ? "bg-[#EAF3FF] text-[#165BD5]"
                        : "bg-[#FFF2F0] text-[#BF2930]",
                  )}
                >
                  预估契合度 {current.preScreenScore}%
                </span>
                {current.isLikelyBrandAccount ? (
                  <span className="rounded bg-[#FFF2F0] px-2 py-0.5 text-[11px] font-semibold text-[#BF2930]">
                    ⚠️ 疑似品牌官方号
                  </span>
                ) : null}
              </div>
            </div>

            {current.bio ? (
              <p className="mt-2 line-clamp-2 text-xs leading-relaxed text-[#284469]">{current.bio}</p>
            ) : null}

            <div className="mt-2.5 flex flex-wrap gap-1.5">
              {current.visualSceneTags.length > 0 ? (
                current.visualSceneTags.map((tag) => (
                  <Badge key={tag} className="bg-[#EAF3FF] text-[#165BD5]">
                    {tag}
                  </Badge>
                ))
              ) : (
                <span className="text-xs text-muted-foreground">暂未命中垂类场景关键词</span>
              )}
            </div>
          </div>

          <div>
            <div className="mb-1.5 flex items-center justify-between text-xs text-[#516582]">
              <span className="font-semibold text-[#284469]">
                近期作品视觉九/十二宫格（共 {points.length} 帖，点击查看原帖拆解）
              </span>
              <span>红角标 = 低流异常帖</span>
            </div>
            {points.length === 0 ? (
              <div className="rounded-lg border border-dashed border-[#CCD9E9] py-10 text-center text-xs text-muted-foreground">
                该达人由手工登记，库内暂无关联采集帖子封面
              </div>
            ) : (
              <div className="grid grid-cols-3 gap-2 sm:grid-cols-4">
                {points.map((pt) => (
                  <Link
                    key={pt.id}
                    href={viralHref(pt.id)}
                    title={pt.caption || "查看该帖详情"}
                    className="group relative aspect-square overflow-hidden rounded-md border border-[#DCE7F5] bg-[#0E1A2B]"
                  >
                    {pt.coverUrl ? (
                      // biome-ignore lint/performance/noImgElement: 本站登录态鉴权素材图
                      <img
                        src={pt.coverUrl}
                        alt=""
                        loading="lazy"
                        className="size-full object-cover transition-transform group-hover:scale-105"
                      />
                    ) : (
                      <div className="grid size-full place-items-center px-1.5 text-center text-[11px] text-[#B9CAE3]">
                        {pt.caption.slice(0, 18) || "无封面"}
                      </div>
                    )}
                    {pt.hasVideo ? (
                      <span className="absolute top-1 right-1 rounded bg-black/70 px-1 py-0.2 text-[10px] text-white">
                        ▶
                      </span>
                    ) : null}
                    {pt.isLowTraffic ? (
                      <span className="absolute top-1 left-1 rounded bg-[#E5484D] px-1 py-0.2 text-[10px] font-bold text-white">
                        低流
                      </span>
                    ) : null}
                    <span className="absolute inset-x-0 bottom-0 truncate bg-black/65 px-1.5 py-0.5 text-[10px] text-white tabular-nums">
                      {pt.metricKind === "play"
                        ? `▶ ${formatCompact(pt.playCount)}`
                        : `♥ ${formatCompact(pt.likeCount)}`}
                    </span>
                  </Link>
                ))}
              </div>
            )}
          </div>
        </div>

        {/* 右侧：核心指标 + 近 12 帖中位数波动柱状图 + 个性化破冰草稿 + A/D/S 一秒分流 */}
        <div className="flex flex-col gap-3.5">
          <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
            <div className="rounded-lg border border-[#DCE7F5] bg-white px-3 py-2.5">
              <span className="block text-xs text-muted-foreground">粉丝规模</span>
              <span className="mt-0.5 block text-lg font-bold tabular-nums">
                {formatCompact(current.followers)}
              </span>
            </div>
            <div className="rounded-lg border border-[#DCE7F5] bg-white px-3 py-2.5">
              <span className="block text-xs text-muted-foreground">
                中位数{current.medianPlayCount !== null ? "播放" : "点赞"}
              </span>
              <span className="mt-0.5 block text-lg font-bold text-[#165BD5] tabular-nums">
                {formatCompact(current.medianPlayCount ?? current.medianLikeCount)}
              </span>
            </div>
            <div className="rounded-lg border border-[#DCE7F5] bg-white px-3 py-2.5">
              <span className="block text-xs text-muted-foreground">上榜爆款 / 采集帖</span>
              <span className="mt-0.5 block text-lg font-bold tabular-nums">
                {current.hotCount} / {current.postCount}
              </span>
            </div>
            <div className="rounded-lg border border-[#DCE7F5] bg-white px-3 py-2.5">
              <span className="block text-xs text-muted-foreground">近 12 帖低流异常</span>
              <span
                className={cn(
                  "mt-0.5 block text-lg font-bold tabular-nums",
                  current.lowTrafficPostCount > 0 ? "text-[#E5484D]" : "text-[#146B49]",
                )}
              >
                {current.lowTrafficPostCount} 帖
              </span>
            </div>
          </div>

          {/* 近 12 帖流量稳定性柱状图 */}
          <div className="rounded-lg border border-[#DCE7F5] bg-white p-3.5">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <span className="font-bold text-[#182D4B]">
                📊 近 {points.length} 帖流量稳定性波动图（防单篇爆款幸存者偏差）
              </span>
              <span className="text-muted-foreground tabular-nums">
                虚线 = 中位数 {formatCompact(primaryMedian)} · 红色柱 = 播放 &lt; 1,000（或点赞 &lt; 35）
              </span>
            </div>

            {points.length === 0 ? (
              <p className="py-6 text-center text-xs text-muted-foreground">暂无帖子流量序列</p>
            ) : (
              <div className="relative mt-3 flex h-28 items-end gap-2 border-b border-[#E6EEF8] px-1 pt-4">
                {medianPct !== null ? (
                  <div
                    style={{ bottom: `${medianPct}%` }}
                    className="pointer-events-none absolute inset-x-0 border-t border-dashed border-[#165BD5]/70"
                  />
                ) : null}
                {points.map((pt, idx) => {
                  const heightPct = Math.max(10, Math.round((pt.metricValue / maxBar) * 100));
                  return (
                    <Link
                      key={pt.id}
                      href={viralHref(pt.id)}
                      title={`#${idx + 1} · ${pt.metricKind === "play" ? `播放 ${pt.playCount}` : `点赞 ${pt.likeCount}`} · ${pt.caption.slice(0, 50)}`}
                      className="group flex h-full flex-1 flex-col items-center justify-end"
                    >
                      <span className="mb-1 text-[10px] text-muted-foreground tabular-nums">
                        {formatCompact(pt.metricValue)}
                      </span>
                      <div
                        style={{ height: `${heightPct}%` }}
                        className={cn(
                          "w-full max-w-[34px] rounded-t transition-opacity group-hover:opacity-85",
                          pt.isLowTraffic ? "bg-[#E5484D]" : "bg-[#1677FF]",
                        )}
                      />
                    </Link>
                  );
                })}
              </div>
            )}
          </div>

          {/* 个性化破冰邀约草稿与邮箱一键唤起 */}
          <div className="rounded-lg border border-[#DCE7F5] bg-[#FAFBFD] p-3.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-bold text-[#182D4B]">
                ✉️ AI 个性化破冰建联草稿（引用达人真实代表作，人工确认后发送）
              </span>
              <div className="flex flex-wrap gap-1.5">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => {
                    navigator.clipboard
                      .writeText(draft)
                      .then(() => toast.success("破冰文案已复制到剪贴板"))
                      .catch(() => toast.error("复制失败，请手动复制"));
                  }}
                >
                  复制文案
                </Button>
                {composeLinks?.gmailComposeUrl ? (
                  <Button
                    size="sm"
                    variant="outline"
                    render={
                      <a href={composeLinks.gmailComposeUrl} target="_blank" rel="noopener noreferrer" />
                    }
                    nativeButton={false}
                  >
                    Gmail 建草稿 ↗
                  </Button>
                ) : null}
                {composeLinks?.mailtoUrl ? (
                  <Button
                    size="sm"
                    variant="outline"
                    render={<a href={composeLinks.mailtoUrl} />}
                    nativeButton={false}
                  >
                    邮件客户端 ↗
                  </Button>
                ) : null}
              </div>
            </div>

            <div className="mt-2 grid gap-2">
              <Input
                value={contact}
                onChange={(e) => setContact(e.target.value)}
                placeholder="商务邮箱或联系方式（选填；保存后仅负责人与管理员可见）"
                disabled={!canWrite || pending !== null}
                className="h-8 text-xs"
              />
              <Textarea
                rows={3}
                maxLength={1000}
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                disabled={!canWrite || pending !== null}
                className="text-xs leading-relaxed"
              />
            </div>
          </div>

          {/* 拒因快选芯片 + A / D / S 一秒审核操作栏 */}
          {canWrite ? (
            <div className="flex flex-col gap-2.5 rounded-lg border border-[#DCE7F5] bg-white p-3.5">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-xs font-medium text-[#516582]">淘汰原因标签（数字键 1-6 切换）：</span>
                {creatorRejectionReasons.map((r, idx) => (
                  <button
                    key={r}
                    type="button"
                    onClick={() => setReason(r)}
                    className={cn(
                      "rounded-full border px-2.5 py-0.5 text-xs transition-colors",
                      reason === r
                        ? "border-[#BF2930] bg-[#FFF2F0] font-semibold text-[#BF2930]"
                        : "border-[#D3E0F0] bg-[#F7FAFF] text-[#284469] hover:border-[#9DBCE3]",
                    )}
                  >
                    [{idx + 1}] {CREATOR_REJECTION_REASON_LABELS[r]}
                  </button>
                ))}
              </div>

              <div className="flex flex-wrap items-center gap-2.5">
                <Button
                  type="button"
                  onClick={() => void runTriage("approve")}
                  disabled={pending !== null}
                  className="bg-[#146B49] text-white hover:bg-[#0F5439]"
                >
                  {pending === "approve" ? "正在认领保存…" : "[A] 通过并认领保存草稿"}
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => void runTriage("decline")}
                  disabled={pending !== null}
                  className="border-[#E5484D] text-[#BF2930] hover:bg-[#FFF2F0]"
                >
                  {pending === "decline"
                    ? "正在标记淘汰…"
                    : `[D] 不通过（${CREATOR_REJECTION_REASON_LABELS[reason]}）`}
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => void runTriage("defer")}
                  disabled={pending !== null}
                >
                  [S] 待定下一位
                </Button>
              </div>

              {error ? (
                <p role="alert" className="text-xs text-[#BF2930]">
                  {error}
                </p>
              ) : null}
            </div>
          ) : null}
        </div>
      </div>
    </Panel>
  );
}
