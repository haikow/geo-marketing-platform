"use client";

// “修改创作想法 / 看素材生成候选”预览与采用弹窗：
// 修改想法（或由 Hydrogen 识别素材生成候选）→ 预览新草稿与短视频分镜 → 采用（新建待确认版本）或保留当前稿。

import type { ContentDetail, GenerationJobView } from "@geo-platform/core";
import type { ContentFormat } from "@geo-platform/shared";
import { cn } from "cn";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { AppDialog } from "@/components/app/app-dialog";
import { inProgress } from "@/components/app/generation-flow";
import {
  GeneratingDialog,
  GenerationFailureDialog,
  type Job,
  jobFromView,
  useJobPolling,
} from "@/components/app/generation-status";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { api, errorMessage } from "@/lib/api-client";
import { useRequestKey } from "@/lib/request-key";

type Stage = "edit" | "generating" | "preview" | "failed";

const TITLE_CLASS_NAME = "text-[21px] leading-snug font-bold text-[#19283A]";
const BUTTON_ROW_CLASS_NAME = "flex items-center justify-between gap-3 pt-4";

interface CreativeIdeaDialogsProps {
  detail: ContentDetail;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  pollLimitMs: number;
  candidateJob: GenerationJobView | null;
  /** 从外部（例如“看已选素材生成候选”）刚发起的新候选任务 */
  externalCandidateJob?: Job | null;
  onExternalJobConsumed?: () => void;
}

export function CreativeIdeaDialogs({
  detail,
  open,
  onOpenChange,
  pollLimitMs,
  candidateJob,
  externalCandidateJob = null,
  onExternalJobConsumed,
}: CreativeIdeaDialogsProps) {
  const router = useRouter();
  const requestKey = useRequestKey();
  const [stage, setStage] = useState<Stage>("edit");
  const [idea, setIdea] = useState(detail.creativeIdea ?? "");
  const [contentFormat, setContentFormat] = useState<ContentFormat>(
    detail.currentVersion?.contentFormat ?? "image_post",
  );
  const [job, setJob] = useState<Job | null>(() => (candidateJob ? jobFromView(candidateJob) : null));
  const [submitting, setSubmitting] = useState<"request" | "adopt" | "retry" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [retryError, setRetryError] = useState<string | null>(null);

  useEffect(() => {
    if (!externalCandidateJob) return;
    setJob(externalCandidateJob);
    setStage(inProgress(externalCandidateJob) ? "generating" : "preview");
    onOpenChange(true);
    onExternalJobConsumed?.();
  }, [externalCandidateJob, onOpenChange, onExternalJobConsumed]);

  const onProgress = useCallback(
    (latest: Job) => {
      setJob(latest);
      if (inProgress(latest)) return;
      if (open) {
        setStage(latest.status === "succeeded" ? "preview" : "failed");
        return;
      }
      if (latest.status === "succeeded") {
        toast("Hydrogen 新候选已生成", {
          description: "打开后可以预览文案与分镜，再决定是否采用。",
          action: { label: "预览", onClick: () => onOpenChange(true) },
        });
      } else {
        toast.error("新候选没有生成成功", {
          description: "打开后可以用原请求重试。",
          action: { label: "打开", onClick: () => onOpenChange(true) },
        });
      }
    },
    [open, onOpenChange],
  );
  const expired = useJobPolling(job, onProgress, pollLimitMs);

  // biome-ignore lint/correctness/useExhaustiveDependencies: 只在打开的那一刻看一次任务状态
  useEffect(() => {
    if (!open) return;
    setError(null);
    setRetryError(null);
    setIdea(detail.creativeIdea ?? "");
    setContentFormat(detail.currentVersion?.contentFormat ?? "image_post");
    setStage(
      inProgress(job)
        ? "generating"
        : job?.status === "succeeded"
          ? "preview"
          : job?.status === "failed"
            ? "failed"
            : "edit",
    );
  }, [open]);

  function close() {
    if (job?.status === "failed") setJob(null);
    setError(null);
    setRetryError(null);
    onOpenChange(false);
  }

  function keepCurrent() {
    setJob(null);
    setError(null);
    onOpenChange(false);
  }

  async function requestCandidate() {
    if (submitting) return;
    const trimmed = idea.trim();
    if (!trimmed) {
      setError("请写下创作想法或改写方向");
      return;
    }
    const input = { contentId: detail.id, idea: trimmed, contentFormat };
    setSubmitting("request");
    setError(null);
    try {
      const created = await api<Job>("/api/v1/generations/idea-candidates", {
        method: "POST",
        body: JSON.stringify({ requestId: requestKey(input), ...input }),
      });
      setJob(created);
      setStage("generating");
      router.refresh();
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      setSubmitting(null);
    }
  }

  async function adopt() {
    if (submitting || !job) return;
    const version = detail.currentVersion;
    if (!version) {
      setError("稿件还没有内容，不能采用");
      return;
    }
    setSubmitting("adopt");
    setError(null);
    try {
      await api(`/api/v1/generations/${job.id}/adopt`, {
        method: "POST",
        body: JSON.stringify({ contentId: detail.id, baseVersionId: version.id }),
      });
      setJob(null);
      onOpenChange(false);
      toast.success("已采用 Hydrogen 新草稿，可以继续编辑或合成视频");
      router.refresh();
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      setSubmitting(null);
    }
  }

  async function retry() {
    if (submitting || !job) return;
    setSubmitting("retry");
    setRetryError(null);
    try {
      const requeued = await api<Job>(`/api/v1/generations/${job.id}/retry`, { method: "POST" });
      setJob(requeued);
      setStage("generating");
    } catch (failure) {
      setRetryError(errorMessage(failure));
    } finally {
      setSubmitting(null);
    }
  }

  const preview = job?.status === "succeeded" ? job.preview : null;
  const busy = submitting !== null;

  return (
    <>
      {open && stage === "edit" ? (
        <AppDialog
          open
          onOpenChange={(next) => {
            if (!next) close();
          }}
          title={detail.creativeIdea ? "修改创作想法" : "用 Hydrogen 按想法改写 / 生成分镜"}
          hideClose
          titleClassName={TITLE_CLASS_NAME}
          className="sm:max-w-[660px]"
        >
          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={() => setContentFormat("image_post")}
              className={cn(
                "rounded-md border px-3 py-2 text-left text-xs transition-colors",
                contentFormat === "image_post"
                  ? "border-[#165BD5] bg-[#EFF6FF] font-bold text-[#165BD5]"
                  : "border-border text-foreground",
              )}
            >
              生成图文帖文案
            </button>
            <button
              type="button"
              onClick={() => setContentFormat("short_video")}
              className={cn(
                "rounded-md border px-3 py-2 text-left text-xs transition-colors",
                contentFormat === "short_video"
                  ? "border-[#165BD5] bg-[#EFF6FF] font-bold text-[#165BD5]"
                  : "border-border text-foreground",
              )}
            >
              生成短视频文案 + 9:16 分镜脚本
            </button>
          </div>
          <Textarea
            aria-label="创作想法"
            value={idea}
            rows={4}
            maxLength={500}
            placeholder="例如：改成面向美国旅行人群的 12 秒 Reels 短视频脚本，前 3 秒突出解放双手记录灵感…"
            className="border-[#D5E0EE] bg-[#F0F6FD] text-[#19283A]"
            onChange={(event) => {
              setIdea(event.target.value);
              setError(null);
            }}
          />
          <p className="text-[13px] text-[#50677E]">
            Hydrogen 生成候选后可先预览文案与分镜，确认采用才会建立新版本。
          </p>
          {error ? (
            <p role="alert" className="text-[#BF2930]">
              {error}
            </p>
          ) : null}
          <div className={BUTTON_ROW_CLASS_NAME}>
            <Button
              variant="outline"
              className="border-[#D5E0EE] font-bold text-[#165BD5]"
              onClick={close}
              disabled={busy}
            >
              返回当前稿
            </Button>
            <Button
              className="bg-[#165BD5] font-bold hover:bg-[#165BD5]"
              onClick={requestCandidate}
              disabled={busy}
            >
              {submitting === "request" ? "正在提交…" : "用 Hydrogen 生成候选"}
            </Button>
          </div>
        </AppDialog>
      ) : null}

      {open && stage === "generating" && job ? (
        <GeneratingDialog job={job} expired={expired} title="Hydrogen 正在生成候选" onClose={close} />
      ) : null}

      {open && stage === "preview" && preview ? (
        <AppDialog
          open
          onOpenChange={(next) => {
            if (!next) keepCurrent();
          }}
          title="预览 Hydrogen 新草稿"
          hideClose
          titleClassName={TITLE_CLASS_NAME}
          className="sm:max-w-[700px]"
        >
          <p className="text-sm font-bold text-[#165BD5]">
            {preview.videoScript ? "新候选（含英文文案 + 9:16 短视频分镜）" : "新候选"}
          </p>
          <p className="text-[17px] leading-snug font-bold text-[#19283A]">{preview.title}</p>
          <p className="text-sm whitespace-pre-wrap text-[#19283A]">{preview.body}</p>
          {preview.hashtags.length > 0 ? (
            <p className="text-sm text-[#516582]">{preview.hashtags.join(" ")}</p>
          ) : null}
          {preview.videoScript ? (
            <div className="flex flex-col gap-2 rounded-lg border border-[#D5E4FA] bg-[#F7FAFF] p-3 text-xs">
              <p className="font-bold text-[#182D4B]">前 3 秒钩子：{preview.videoScript.hookLine}</p>
              <ul className="flex flex-col gap-1.5">
                {preview.videoScript.scenes.map((scene) => (
                  <li key={scene.index} className="rounded border border-[#E3ECF8] bg-white p-2">
                    <p className="font-bold text-[#165BD5]">
                      镜 {scene.index}（{scene.durationSec}s）· 花字：{scene.overlayText}
                    </p>
                    <p className="mt-0.5 text-[#516582]">画面：{scene.shotDescription}</p>
                    {scene.voiceover ? (
                      <p className="mt-0.5 text-[#19283A]">口播：{scene.voiceover}</p>
                    ) : null}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
          {error ? (
            <p role="alert" className="text-[#BF2930]">
              {error}
            </p>
          ) : null}
          <div className={BUTTON_ROW_CLASS_NAME}>
            <Button
              variant="outline"
              className="border-[#D5E0EE] font-bold text-[#165BD5]"
              onClick={keepCurrent}
              disabled={busy}
            >
              保留当前稿
            </Button>
            <Button className="bg-[#165BD5] font-bold hover:bg-[#165BD5]" onClick={adopt} disabled={busy}>
              {submitting === "adopt" ? "正在采用…" : "采用并继续编辑"}
            </Button>
          </div>
        </AppDialog>
      ) : null}

      {open && stage === "failed" && job ? (
        <GenerationFailureDialog
          job={job}
          retryError={retryError}
          retrying={submitting === "retry"}
          onRetry={retry}
          onClose={close}
        />
      ) : null}
    </>
  );
}
