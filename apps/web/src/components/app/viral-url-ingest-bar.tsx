"use client";

// 爆款库顶部的「单链秒抓入库栏」：粘贴小红书 / IG / TikTok / YouTube / X / Reddit / Kickstarter 单帖链接，
// 一键拉取无水印原片/封面 + 真实评论树入库，并自动将作者沉淀进达人候选池。

import type { ViralUrlIngestResult } from "@geo-platform/core";
import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import { toast } from "sonner";
import { Panel } from "@/components/app/panel";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { api, errorMessage, type Jsonified } from "@/lib/api-client";
import { viralHref } from "@/lib/links";
import { useRequestKey } from "@/lib/request-key";

export function ViralUrlIngestBar({ canWrite }: { canWrite: boolean }) {
  const router = useRouter();
  const requestKey = useRequestKey();
  const epochRef = useRef(0);

  const [url, setUrl] = useState("");
  const [openComments, setOpenComments] = useState(true);
  const [downloadMedia, setDownloadMedia] = useState(true);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!canWrite) return null;

  async function submitIngest() {
    const trimmed = url.trim();
    if (!trimmed || pending) return;
    setPending(true);
    setError(null);
    try {
      const requestId = requestKey({
        kind: "viral-url-ingest",
        url: trimmed,
        openComments,
        downloadMedia,
        epoch: epochRef.current,
      });
      const res = await api<Jsonified<ViralUrlIngestResult>>("/api/v1/viral/ingest-url", {
        method: "POST",
        body: JSON.stringify({
          requestId,
          url: trimmed,
          openComments,
          downloadMedia,
        }),
      });
      epochRef.current += 1;
      setUrl("");
      toast.success(
        `单链入库成功：@${res.post.ownerUsername || "未知作者"} · 媒体 ${res.mediaCopied} 个 · 评论 ${res.commentsImported} 条`,
      );
      router.push(viralHref(res.post.id));
      router.refresh();
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      setPending(false);
    }
  }

  return (
    <Panel>
      <form
        className="flex flex-col gap-2.5"
        onSubmit={(event) => {
          event.preventDefault();
          void submitIngest();
        }}
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <span className="text-sm font-bold text-[#182D4B]">⚡ 粘贴单帖链接秒抓无水印原片入库</span>
            <span className="ml-2 text-xs text-muted-foreground">
              支持小红书 / Instagram / TikTok / YouTube / X / Reddit / Kickstarter，自动沉淀作者进达人候选池
            </span>
          </div>
          <div className="flex items-center gap-4 text-xs text-[#284469]">
            <label className="flex cursor-pointer items-center gap-1.5">
              <input
                type="checkbox"
                checked={downloadMedia}
                onChange={(e) => setDownloadMedia(e.target.checked)}
                className="accent-[#1677FF]"
              />
              下载无水印原片/封面
            </label>
            <label className="flex cursor-pointer items-center gap-1.5">
              <input
                type="checkbox"
                checked={openComments}
                onChange={(e) => setOpenComments(e.target.checked)}
                className="accent-[#1677FF]"
              />
              同步展开采集评论树
            </label>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <Input
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            placeholder="https://www.xiaohongshu.com/explore/... 或 IG / TikTok / YouTube / Reddit / Kickstarter 链接"
            spellCheck={false}
            disabled={pending}
            className="h-9 min-w-[260px] flex-1"
          />
          <Button type="submit" disabled={pending || !url.trim()}>
            {pending ? "正在秒抓原片与评论…" : "秒抓入库并打开"}
          </Button>
        </div>

        {error ? (
          <p role="alert" className="text-xs text-[#BF2930]">
            {error}
          </p>
        ) : null}
      </form>
    </Panel>
  );
}
