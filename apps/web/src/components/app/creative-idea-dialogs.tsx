"use client";

// “修改创作想法”的两个弹窗（PRD 3.4.6；交互原型 P0 的 AI 创建）：
// 修改想法 → 生成一份候选 → 预览新草稿 → 采用（新建一个待确认版本）或保留当前稿。
// 采用之前稿件本身不变；候选所基于的版本比当前版本旧时 core 会拒绝采用，这里只把原因说清楚。

import type { ContentDetail, GenerationJobView } from "@geo-platform/core";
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

/** 原型里这两个弹窗的标题是 21 号，右上角没有“关闭”，操作都在正文底部。 */
const TITLE_CLASS_NAME = "text-[21px] leading-snug font-bold text-[#19283A]";
const BUTTON_ROW_CLASS_NAME = "flex items-center justify-between gap-3 pt-4";

interface CreativeIdeaDialogsProps {
  detail: ContentDetail;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** 最多等多久：和“AI 创建”弹窗用同一个口径 */
  pollLimitMs: number;
  /** 这篇稿件当天还没处理完的候选：生成要好几分钟，页面刷新后接着显示进度、预览或失败 */
  candidateJob: GenerationJobView | null;
}

export function CreativeIdeaDialogs({
  detail,
  open,
  onOpenChange,
  pollLimitMs,
  candidateJob,
}: CreativeIdeaDialogsProps) {
  const router = useRouter();
  const requestKey = useRequestKey();
  const [stage, setStage] = useState<Stage>("edit");
  const [idea, setIdea] = useState(detail.creativeIdea ?? "");
  const [job, setJob] = useState<Job | null>(() => (candidateJob ? jobFromView(candidateJob) : null));
  const [submitting, setSubmitting] = useState<"request" | "adopt" | "retry" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [retryError, setRetryError] = useState<string | null>(null);

  const onProgress = useCallback(
    (latest: Job) => {
      setJob(latest);
      if (inProgress(latest)) return;
      if (open) {
        // 弹窗开着：生成结束就直接换到对应的弹窗——预览新草稿，或者“生成失败”（能用原请求重试）。
        setStage(latest.status === "succeeded" ? "preview" : "failed");
        return;
      }
      // 弹窗已经关掉：提示一声，由员工决定什么时候来处理。
      if (latest.status === "succeeded") {
        toast("新草稿已生成", {
          description: "打开后可以预览，再决定是否采用。",
          action: { label: "预览", onClick: () => onOpenChange(true) },
        });
      } else {
        toast.error("新草稿没有生成成功", {
          description: "打开后可以用原请求重试。",
          action: { label: "打开", onClick: () => onOpenChange(true) },
        });
      }
    },
    [open, onOpenChange],
  );
  const expired = useJobPolling(job, onProgress, pollLimitMs);

  // 打开时按手头的任务决定停在哪一步：生成中、待预览或失败的候选接着上次的显示。
  // biome-ignore lint/correctness/useExhaustiveDependencies: 只在打开的那一刻看一次任务状态
  useEffect(() => {
    if (!open) return;
    setError(null);
    setRetryError(null);
    setIdea(detail.creativeIdea ?? "");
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
    // 失败的任务关掉就算看过了；还在生成的留在后台，完成后会提示。
    if (job?.status === "failed") setJob(null);
    setError(null);
    setRetryError(null);
    onOpenChange(false);
  }

  function keepCurrent() {
    // 保留当前稿：这份候选不再提示。之后还想要，可以再点“修改想法”重新生成。
    setJob(null);
    setError(null);
    onOpenChange(false);
  }

  async function requestCandidate() {
    if (submitting) return;
    const trimmed = idea.trim();
    if (!trimmed) {
      setError("请写下创作想法");
      return;
    }
    const input = { contentId: detail.id, idea: trimmed };
    setSubmitting("request");
    setError(null);
    try {
      const created = await api<Job>("/api/v1/generations/idea-candidates", {
        method: "POST",
        body: JSON.stringify({ requestId: requestKey(input), ...input }),
      });
      setJob(created);
      setStage("generating");
      // 生成候选占一次当日额度，刷新后页面上的次数才会跟着变。
      router.refresh();
    } catch (error) {
      setError(errorMessage(error));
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
      // 采用后当前版本变了：关掉弹窗，重新读取服务端数据，表单以新版本重新挂载。
      setJob(null);
      onOpenChange(false);
      toast.success("已采用新草稿，可以继续编辑");
      router.refresh();
    } catch (error) {
      setError(errorMessage(error));
    } finally {
      setSubmitting(null);
    }
  }

  /** 用原请求重试：回到生成中，沿用原来填的想法。 */
  async function retry() {
    if (submitting || !job) return;
    setSubmitting("retry");
    setRetryError(null);
    try {
      const requeued = await api<Job>(`/api/v1/generations/${job.id}/retry`, { method: "POST" });
      setJob(requeued);
      setStage("generating");
    } catch (error) {
      setRetryError(errorMessage(error));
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
          title="修改创作想法"
          hideClose
          titleClassName={TITLE_CLASS_NAME}
          className="sm:max-w-[640px]"
        >
          <Textarea
            aria-label="创作想法"
            value={idea}
            rows={3}
            maxLength={300}
            className="bg-[#F0F6FD] text-[#19283A] border-[#D5E0EE]"
            onChange={(event) => {
              setIdea(event.target.value);
              setError(null);
            }}
          />
          <p className="text-[13px] text-[#50677E]">生成候选后，可以预览并选择是否采用。</p>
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
              {submitting === "request" ? "正在提交…" : "生成候选"}
            </Button>
          </div>
        </AppDialog>
      ) : null}

      {open && stage === "generating" && job ? (
        <GeneratingDialog job={job} expired={expired} title="正在生成候选" onClose={close} />
      ) : null}

      {open && stage === "preview" && preview ? (
        <AppDialog
          open
          onOpenChange={(next) => {
            // 没有“关闭”按钮：按 Esc 或点遮罩等同“保留当前稿”。
            if (!next) keepCurrent();
          }}
          title="预览新草稿"
          hideClose
          titleClassName={TITLE_CLASS_NAME}
          className="sm:max-w-[640px]"
        >
          <p className="text-sm font-bold text-[#165BD5]">新候选</p>
          <p className="text-[17px] leading-snug font-bold text-[#19283A]">{preview.title}</p>
          <p className="whitespace-pre-wrap text-sm text-[#19283A]">{preview.body}</p>
          {preview.hashtags.length > 0 ? (
            <p className="text-sm text-[#516582]">{preview.hashtags.join(" ")}</p>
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
