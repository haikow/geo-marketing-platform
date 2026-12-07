"use client";

// 生成任务在浏览器端的公共部分：轮询进度、“第 n 次尝试”、生成中与生成失败两个弹窗。
// “AI 创建”和“修改创作想法”都用它，两处的进度与失败反馈保持一致。

import type { GenerationJobView } from "@geo-platform/core";
import { useEffect, useRef, useState } from "react";
import { AppDialog } from "@/components/app/app-dialog";
import { inProgress } from "@/components/app/generation-flow";
import { Button } from "@/components/ui/button";
import { api, type Jsonified } from "@/lib/api-client";

const POLL_INTERVAL_MS = 2000;
/** 等得太久之后的查询间隔：不再是员工盯着的高频进度，放宽一些。 */
const SLOW_POLL_INTERVAL_MS = 10_000;

/** 经接口拿到的生成任务 */
export type Job = Jsonified<GenerationJobView>;

/** 服务端组件直接传进来的任务带着真正的 Date；换成接口返回的那种形式，和轮询拿到的一致。 */
export function jobFromView(view: GenerationJobView): Job {
  return {
    ...view,
    createdAt: view.createdAt.toISOString(),
    startedAt: view.startedAt?.toISOString() ?? null,
    finishedAt: view.finishedAt?.toISOString() ?? null,
    candidates: view.candidates.map((candidate) => ({
      ...candidate,
      createdAt: candidate.createdAt.toISOString(),
    })),
  };
}

/**
 * 任务在排队或生成时每两秒查一次进度，查到的最新状态交给 onProgress。
 * 超过 limitMs 还没结果就返回 true：本地大模型一次可能要好几分钟，等太久时把选择权交回给员工，
 * 弹窗里提示可以先关掉。查询并不停，只是放慢——答应了“完成后会在这里提示”，就得真的查到结束。
 */
export function useJobPolling(job: Job | null, onProgress: (job: Job) => void, limitMs: number): boolean {
  // “等太久”记在具体的任务上：换了一个任务，或失败后重试，都要重新开始计。
  const [expiredId, setExpiredId] = useState<string | null>(null);
  // 截止时间跟着“这一次排队”走：从排队变成生成中不重新计时，失败后重试才重新计时。
  const deadline = useRef<{ key: string; at: number } | null>(null);
  const id = job?.id ?? null;
  const status = job?.status ?? null;
  const attempt = job?.attempt ?? 0;
  // 只取用得到的几个字段进依赖表：每次查询都会换一个新的任务对象，直接依赖它会让计时器不停重建。
  const createdAt = job?.createdAt ?? null;
  const startedAt = job?.startedAt ?? null;
  const running = inProgress(job);
  // 任务已经结束，“等太久”这句提示就不再需要。
  const expired = expiredId === job?.id && running;

  useEffect(() => {
    if (!id || !running) return;
    const key = `${id}:${attempt}`;
    if (deadline.current?.key !== key) {
      // 从任务开始排队或开始执行算起。重新接上一个已经在跑的任务时（比如页面刷新后），
      // 剩下的时间按它的实际进度算，而不是从现在起再等满一轮。
      const began =
        status === "queued"
          ? Date.now()
          : Math.max(Date.parse(createdAt ?? ""), startedAt ? Date.parse(startedAt) : 0);
      deadline.current = { key, at: (Number.isNaN(began) ? Date.now() : began) + limitMs };
      setExpiredId(null);
    }
    let active = true;
    const timer = setInterval(
      async () => {
        if (!expired && Date.now() > (deadline.current?.at ?? 0)) {
          if (active) setExpiredId(id);
          return;
        }
        try {
          const latest = await api<Job>(`/api/v1/generations/${id}`);
          if (!inProgress(latest)) clearInterval(timer);
          if (active) onProgress(latest);
        } catch {
          // 查询失败不打断页面，下一轮再试。
        }
      },
      expired ? SLOW_POLL_INTERVAL_MS : POLL_INTERVAL_MS,
    );
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [id, status, attempt, running, limitMs, onProgress, expired, createdAt, startedAt]);

  return expired;
}

/** 原型文案“GEN-1004 · 第 1 次尝试”：排队中的任务还没被领走，即将开始的是下一次尝试。 */
export function attemptLabel(job: Job): string {
  const attempt = job.status === "queued" ? job.attempt + 1 : job.attempt;
  return `${job.code} · 第 ${attempt} 次尝试`;
}

/** 超时用原型里的一句话；其他失败把原因原样告诉员工。两种情况都保留着原请求和输入，可以重试。 */
export function failureMessage(job: Job): string {
  return job.error?.code === "LLM_TIMEOUT"
    ? "生成超时。已保存同一业务请求和输入。"
    : (job.error?.message ?? "生成没有完成。已保存同一业务请求和输入。");
}

interface GeneratingDialogProps {
  job: Job;
  /** 等得太久、已经停止自动查询时提示员工可以稍后再看 */
  expired: boolean;
  title: string;
  onClose: () => void;
}

export function GeneratingDialog({ job, expired, title, onClose }: GeneratingDialogProps) {
  return (
    <AppDialog
      open
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
      title={title}
      footerLeft={
        <Button variant="outline" onClick={onClose}>
          取消
        </Button>
      }
    >
      <p className="font-medium text-foreground">{attemptLabel(job)}</p>
      <p className="text-foreground">正在生成并校验稿件字段…</p>
      {expired ? (
        <p className="text-[#516582]">生成时间较长，仍在处理。可以关闭弹窗，完成后会在这里提示。</p>
      ) : null}
    </AppDialog>
  );
}

interface GenerationFailureDialogProps {
  job: Job;
  /** 重试请求本身失败时的原因 */
  retryError: string | null;
  retrying: boolean;
  onRetry: () => void;
  onClose: () => void;
}

export function GenerationFailureDialog({
  job,
  retryError,
  retrying,
  onRetry,
  onClose,
}: GenerationFailureDialogProps) {
  return (
    <AppDialog
      open
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
      title="生成失败"
      footerLeft={
        <Button variant="outline" onClick={onClose}>
          取消
        </Button>
      }
      footer={
        <Button onClick={onRetry} disabled={retrying}>
          {retrying ? "正在重试…" : "使用原请求重试"}
        </Button>
      }
    >
      <p className="text-[#8E302A]">{failureMessage(job)}</p>
      {retryError ? (
        <p role="alert" className="text-[#BF2930]">
          {retryError}
        </p>
      ) : null}
    </AppDialog>
  );
}
