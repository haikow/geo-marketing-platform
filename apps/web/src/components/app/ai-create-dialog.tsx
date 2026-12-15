"use client";

// “AI 创建”弹窗（PRD 3.4.6；交互原型 03 的 AI 创建）。
// 两条路：① 产品事实 + 关键词 → 推荐选题 → 确认“拟写选题” → 生成单篇英文稿；
// ② 写下创作想法 → 直接生成草稿。成稿都是“待确认”的 AI 稿，要到编辑页由员工确认后才能发布。
// 业务规则都在 core，这里只负责收集输入、展示进度和结果。

import type {
  AssetView,
  EffectiveCatalog,
  EvidenceCitation,
  GenerationJobView,
  QuotaView,
} from "@geo-platform/core";
import {
  type ContentFormat,
  EVIDENCE_KIND_LABELS,
  evidenceKinds,
  isVideoMimeType,
  LIMITS,
} from "@geo-platform/shared";
import { cn } from "cn";
import { useRouter } from "next/navigation";
import { type ReactNode, useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { AppDialog } from "@/components/app/app-dialog";
import {
  type AiCreateStage,
  cancelGoesTo,
  failedOf,
  followsJobs,
  inProgress,
  type OpenedBy,
  stageOfResult,
  stageOnOpen,
} from "@/components/app/generation-flow";
import {
  GeneratingDialog,
  GenerationFailureDialog,
  type Job,
  jobFromView,
  useJobPolling,
} from "@/components/app/generation-status";
import { Notice } from "@/components/app/notice";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Select } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { api, errorMessage } from "@/lib/api-client";
import { useRequestKey } from "@/lib/request-key";

/** 没有想法时“填入示例”放进输入框的那句话 */
const EXAMPLE_IDEA = "写一篇面向美国用户的英文推广帖，介绍会议记录场景，语气简洁。";
const EXAMPLE_VIDEO_IDEA =
  "做一个 12 秒面向美国通勤与旅行人群的 Reels 竖屏短视频：前 3 秒抛出解放双手记录灵感的钩子，展示日常佩戴体验并引导点击链接下载 App。";
/** “可选证据类型”里表示不带的那个值 */
const NO_EVIDENCE = "none";
/** 补充关键词的上限和接口保持一致。超了在页面上直接说清楚，不等到服务端报错。 */
const MAX_EXTRA_KEYWORDS = 8;
const MAX_KEYWORD_LENGTH = 40;

interface EvidenceForm {
  kind: string;
  url: string;
  summary: string;
  verified: boolean;
}

/** 关键词一栏按中英文逗号拆开。 */
function splitKeywords(text: string): string[] {
  return text
    .split(/[，,]/)
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
}

/** 页面上填的证据整理成接口要的形状。“不引用”时不带证据。 */
function evidenceOf(evidence: EvidenceForm): Record<string, unknown>[] {
  if (evidence.kind === NO_EVIDENCE) return [];
  const url = evidence.url.trim();
  return [{ kind: evidence.kind, ...(url ? { url } : {}), summary: evidence.summary.trim() }];
}

function Field({ label, htmlFor, children }: { label: string; htmlFor: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor={htmlFor} className="text-[#284469]">
        {label}
      </Label>
      {children}
    </div>
  );
}

/** 几种任务里只跟最新的那一个：更早的失败任务不再挡着新的请求。 */
function latestOf(jobs: GenerationJobView[], types: GenerationJobView["type"][]): Job | null {
  const latest = jobs.findLast((job) => types.includes(job.type));
  return latest ? jobFromView(latest) : null;
}

interface AiCreateDialogProps {
  /** 今日的次数；读不到时为空，弹窗里就不显示这一行 */
  quota: QuotaView | null;
  /** 生效的产品资料：弹窗里显示它的事实版本，关键词一栏先放上它的关键词 */
  catalog: EffectiveCatalog | null;
  /** 已获授权的素材列表（短视频模式下可选顺带合成 9:16 预览视频） */
  assets?: AssetView[];
  canRequest: boolean;
  /** 最多等多久：由模型配置里的超时时间决定 */
  pollLimitMs: number;
  /** 当天还没处理完的任务：页面刷新后接着显示生成中、待选择或失败 */
  todayJobs: GenerationJobView[];
  /** 从监测页“在新选题中引用”带过来的一条证据 */
  citation: EvidenceCitation | null;
  /** 从爆款库“参考它创作”或切入角度带过来的创作想法与推荐形态 */
  seed: { text: string; note: string; recommendedFormat?: ContentFormat } | null;
}

export function AiCreateDialog({
  quota,
  catalog,
  assets = [],
  canRequest,
  pollLimitMs,
  todayJobs,
  citation,
  seed,
}: AiCreateDialogProps) {
  const router = useRouter();
  const requestKey = useRequestKey();
  const catalogKeywords = catalog?.keywords.map((item) => item.text) ?? [];
  /** 是带着东西进来的（监测页的证据，或爆款库的参考）。 */
  const carried = citation !== null || seed !== null;
  /**
   * 没带东西进来时，弹窗一挂载是关着的；带着证据或参考进来就直接打开。
   */
  const [open, setOpen] = useState(carried);
  /**
   * 弹窗是因为什么打开的，决定生成进度能不能接管它（见 followsJobs）、看完任务的结果回不回表单（见 cancelGoesTo）。
   * 带着证据（或爆款参考）进来的那次以带入的表单为主，当天遗留的任务不来抢；员工手动点开的才跟着任务走。
   * 从这个弹窗发起了新请求，它就转成后一种（见 startFollowing）。
   */
  const [openedBy, setOpenedBy] = useState<OpenedBy>(carried ? "citation" : "manual");
  const [stage, setStage] = useState<AiCreateStage>("form");
  /**
   * “生成失败”里显示的是哪一笔，进入这一步时记下。当天可能有好几笔任务先后失败，
   * 只认记下的这一笔：提示条说的是哪一笔，点开看到的就是哪一笔，别的顶不上来。
   */
  const [failedId, setFailedId] = useState<string | null>(null);
  // 三种任务各占一格，同一时间各只有一个在跟着看。
  const [topicJob, setTopicJob] = useState<Job | null>(() => latestOf(todayJobs, ["topic"]));
  const [ideaJob, setIdeaJob] = useState<Job | null>(() => latestOf(todayJobs, ["idea_draft"]));
  const [draftJob, setDraftJob] = useState<Job | null>(() => latestOf(todayJobs, ["draft"]));
  // 关键词一栏：产品自带的关键词，加上找回来的选题任务当初填的补充关键词。
  const [keywords, setKeywords] = useState(() =>
    [...catalogKeywords, ...(topicJob?.extraKeywords ?? [])].join(", "),
  );
  const [idea, setIdea] = useState(seed?.text ?? "");
  /** 创作想法是从爆款库带进来时的提醒；员工改写或清空后不再显示 */
  const [seedNote, setSeedNote] = useState(seed?.note ?? null);
  const [contentFormat, setContentFormat] = useState<ContentFormat>(seed?.recommendedFormat ?? "image_post");
  const imageAssets = assets.filter((a) => a.kind !== "video" && !isVideoMimeType(a.mimeType));
  const [autoSynthesizeVideo, setAutoSynthesizeVideo] = useState(false);
  const [synthImageIds, setSynthImageIds] = useState<string[]>(() =>
    imageAssets.slice(0, 3).map((a) => a.id),
  );
  const [evidenceKind, setEvidenceKind] = useState(citation?.scope ?? NO_EVIDENCE);
  const [evidenceUrl, setEvidenceUrl] = useState(citation?.url ?? "");
  const [evidenceSummary, setEvidenceSummary] = useState(citation?.summary ?? "");
  /** 这次的证据是从哪条监测证据带过来的；员工手动清空证据后不再提示 */
  const [citedCode, setCitedCode] = useState(citation?.code ?? null);
  const [evidenceVerified, setEvidenceVerified] = useState(false);
  // 正在提交的按钮：提交期间它显示进行中，其他按钮不能点。
  const [submitting, setSubmitting] = useState<"topics" | "idea" | "draft" | "retry" | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [retryError, setRetryError] = useState<string | null>(null);
  // “确认 AI 候选选题”里选中的候选，和“拟写选题”里的文字（可以在候选的基础上改）。
  const [pickedId, setPickedId] = useState<string | null>(() => topicJob?.candidates[0]?.id ?? null);
  const [topicText, setTopicText] = useState<string>(() => topicJob?.candidates[0]?.topic ?? "");

  const evidence: EvidenceForm = {
    kind: evidenceKind,
    url: evidenceUrl,
    summary: evidenceSummary,
    verified: evidenceVerified,
  };
  const failedJob = [draftJob, ideaJob, topicJob].find((job) => job?.id === failedId) ?? null;
  const candidates = topicJob?.status === "succeeded" ? topicJob.candidates : [];
  const picked = candidates.find((item) => item.id === pickedId) ?? null;
  const topicsBusy = inProgress(topicJob) || submitting === "topics";
  const ideaBusy = inProgress(ideaJob) || submitting === "idea";
  const draftBusy = inProgress(draftJob) || submitting === "draft";
  /**
   * 生成进度能不能接管弹窗。弹窗关着，或者是因为带着证据才打开的，都不能：
   * 那时候任务有了结果只弹一条提示，由员工决定什么时候去看。
   */
  const following = followsJobs(open, openedBy);
  // 不能发起的原因。core 还会再拦一次，这里只是提前把按钮变灰并说明原因。
  const blockedReason = !canRequest
    ? "当前身份不能发起 AI 生成"
    : !catalog
      ? "还没有配置生效的产品资料，暂时不能生成"
      : quota?.remaining === 0
        ? "今日额度已用完，明天再试或联系管理员调整"
        : null;

  /**
   * 点提示条上的按钮：来看这一笔任务的结果，停在哪一步见 stageOfResult。
   * 员工是来看结果的，不是来发起请求的，所以弹窗原本因为什么打开并不变：
   * 带着证据进来的那次看完回到证据表单，生成进度也不趁机接管它。
   * 这里不用页面上的其他状态，轮询的回调就不会每次渲染都重建。
   */
  const showResult = useCallback((job: Pick<Job, "id" | "type" | "status">) => {
    const next = stageOfResult(job);
    if (next === null) return;
    setRetryError(null);
    if (next === "failed") setFailedId(job.id);
    setStage(next);
    setOpen(true);
  }, []);

  /** 切到“生成失败”，显示的就是刚失败的这一笔。 */
  const showFailure = useCallback((job: Job) => {
    setFailedId(job.id);
    setStage("failed");
  }, []);

  const onTopicProgress = useCallback(
    (job: Job) => {
      setTopicJob(job);
      if (job.status === "succeeded") {
        // 默认选中第一个候选；员工可以换一个，也可以直接改“拟写选题”。
        const first = job.candidates[0];
        setPickedId(first?.id ?? null);
        setTopicText(first?.topic ?? "");
        if (following) {
          // 弹窗跟着任务走：推荐完成就直接进入“确认 AI 候选选题”。
          setStage("candidates");
        } else {
          // 弹窗没在跟（已经关掉，或是因为带着证据才打开的）：提示一声，由员工决定什么时候来挑选题。
          toast("候选选题已生成", {
            description: "挑一个选题，再生成英文稿。",
            action: { label: "查看候选", onClick: () => showResult(job) },
          });
        }
        return;
      }
      if (job.status !== "failed") return;
      if (following) {
        // 弹窗跟着任务走：推荐失败就换成“生成失败”弹窗，能用原请求重试，不会让人再点一次白扣额度。
        showFailure(job);
        return;
      }
      toast.error("推荐选题没有生成成功", {
        description: "打开后可以用原请求重试。",
        action: { label: "打开", onClick: () => showResult(job) },
      });
    },
    [following, showFailure, showResult],
  );

  /** 按想法成稿和单篇英文稿的结束方式一样：成功就进编辑页，失败就提示用原请求重试。 */
  const onWritingProgress = useCallback(
    (job: Job) => {
      const setSlot = job.type === "idea_draft" ? setIdeaJob : setDraftJob;
      setSlot(job);
      if (job.status === "succeeded" && job.contentId) {
        // 成稿是待确认的 AI 稿：弹窗跟着任务走就直接进编辑页；否则提示一声，由员工决定何时打开。
        setSlot(null);
        if (following) {
          router.push(`/contents/${job.contentId}`);
        } else {
          router.refresh();
          toast("英文稿已生成", {
            description: "是待确认的 AI 稿，核对后才能发布。",
            action: { label: "打开稿件", onClick: () => router.push(`/contents/${job.contentId}`) },
          });
        }
        return;
      }
      if (inProgress(job)) return;
      if (following) {
        showFailure(job);
      } else {
        toast.error("英文稿没有生成成功", {
          description: "打开后可以用原请求重试。",
          action: { label: "打开", onClick: () => showResult(job) },
        });
      }
    },
    [following, showFailure, showResult, router],
  );

  const topicExpired = useJobPolling(topicJob, onTopicProgress, pollLimitMs);
  const ideaExpired = useJobPolling(ideaJob, onWritingProgress, pollLimitMs);
  const draftExpired = useJobPolling(draftJob, onWritingProgress, pollLimitMs);

  // 弹窗停在哪一步只在两处决定：员工点开它的时候（见 show），点提示条上的按钮来看某一笔结果的时候（见 showResult）。
  // 之后各步的切换由上面的进度回调负责。带着证据进来的那次挂载时就是表单，不走这两处，
  // 当天遗留的任务才抢不了它。

  // 地址栏里的引用参数用掉就去掉，刷新页面不会再弹一次。
  useEffect(() => {
    if (carried) router.replace("/", { scroll: false });
  }, [carried, router]);

  function resetFields() {
    setKeywords(catalogKeywords.join(", "));
    setIdea("");
    setSeedNote(null);
    setContentFormat("image_post");
    setAutoSynthesizeVideo(false);
    setEvidenceKind(NO_EVIDENCE);
    setEvidenceUrl("");
    setEvidenceSummary("");
    setEvidenceVerified(false);
    setCitedCode(null);
  }

  /** 员工点“AI 创建”打开弹窗：按手头的任务停在哪一步（见 stageOnOpen），之后跟着任务走。 */
  function show() {
    // 还有任务在生成、或结果等着处理时，保留刚才填写的内容；否则从空白表单开始。
    const active = topicJob !== null || ideaJob !== null || draftJob !== null;
    if (!active) resetFields();
    setFormError(null);
    setRetryError(null);
    setOpenedBy("manual");
    setFailedId(failedOf({ draftJob, ideaJob, topicJob })?.id ?? null);
    setStage(stageOnOpen({ draftJob, ideaJob, topicJob }));
    setOpen(true);
  }

  function close() {
    // 失败提示关掉才算看过，只清显示出来的这一笔；带着证据进来的那次没给人看的失败留着，下次打开再提示，
    // 还能用原请求重试。推荐出来的选题关掉就不再保留。还在生成的留在后台，完成后会提示。
    if (stage === "failed" && failedJob) {
      if (topicJob?.id === failedJob.id) setTopicJob(null);
      if (ideaJob?.id === failedJob.id) setIdeaJob(null);
      if (draftJob?.id === failedJob.id) setDraftJob(null);
    }
    if (stage === "candidates") setTopicJob(null);
    setFormError(null);
    setRetryError(null);
    setStage("form");
    if (cancelGoesTo(openedBy, stage) === "form") return;
    setOpen(false);
    // 证据表单自己关掉以后，这个弹窗就不再属于那条证据：之后再从提示条打开，按手动打开的算。
    setOpenedBy("manual");
  }

  /**
   * 从这个弹窗发起了新请求，或者用原请求重试：从这一刻起弹窗跟着这笔任务走，和手动打开的一样，
   * 推荐完成直接挑选题，成稿完成直接进编辑页。带着证据进来的那次也一样：员工已经在处理这笔请求，不再回到证据表单。
   */
  function startFollowing() {
    setOpenedBy("manual");
  }

  /** 关键词一栏里，产品自带关键词之外的部分才作为“补充关键词”交给接口。 */
  function extraKeywords(): { list: string[]; problem: string | null } {
    const known = new Set(catalogKeywords.map((text) => text.toLowerCase()));
    const list = splitKeywords(keywords).filter((item) => !known.has(item.toLowerCase()));
    if (list.length > MAX_EXTRA_KEYWORDS) {
      return {
        list,
        problem: `补充关键词最多 ${MAX_EXTRA_KEYWORDS} 个（产品自带的不计），请删掉一些。`,
      };
    }
    if (list.some((item) => item.length > MAX_KEYWORD_LENGTH)) {
      return { list, problem: `单个关键词最多 ${MAX_KEYWORD_LENGTH} 个字符，请精简一下。` };
    }
    return { list, problem: null };
  }

  /** 带了证据就要有人核对过来源（设计说明 03.02）。这里先说清楚该怎么办，core 里还会再拦一次。 */
  function evidenceProblem(): string | null {
    if (evidenceKind === NO_EVIDENCE) return null;
    if (!evidenceSummary.trim()) return "选了证据类型就要填写证据摘要；没有证据请把证据类型改回“不引用”。";
    if (!evidenceVerified) return "请先勾选“已人工核对所填证据”，或者把证据类型改回“不引用”。";
    return null;
  }

  /** 两条路共用的输入：补充关键词和证据。有问题时带回一句给员工看的说明。 */
  function sharedInput(): { value: Record<string, unknown>; problem: string | null } {
    const extra = extraKeywords();
    if (extra.problem) return { value: {}, problem: extra.problem };
    const problem = evidenceProblem();
    return {
      problem,
      value: {
        extraKeywords: extra.list,
        evidence: evidenceOf(evidence),
        evidenceVerified: evidenceVerified,
        contentFormat,
      },
    };
  }

  async function startTopics() {
    if (submitting || blockedReason) return;
    const { value, problem } = sharedInput();
    if (problem) {
      setFormError(problem);
      return;
    }
    setSubmitting("topics");
    setFormError(null);
    try {
      const job = await api<Job>("/api/v1/generations/topics", {
        method: "POST",
        body: JSON.stringify({ requestId: requestKey(value), ...value }),
      });
      startFollowing();
      setTopicJob(job);
      // 新请求占了一次当日额度，刷新后弹窗里的“今日已用”才会跟着变。
      router.refresh();
    } catch (error) {
      setFormError(errorMessage(error));
    } finally {
      setSubmitting(null);
    }
  }

  async function startIdeaDraft() {
    if (submitting || blockedReason) return;
    const trimmed = idea.trim();
    if (!trimmed) {
      setFormError("请先写下创作想法");
      return;
    }
    const { value, problem } = sharedInput();
    if (problem) {
      setFormError(problem);
      return;
    }
    const synthIds =
      contentFormat === "short_video" && autoSynthesizeVideo && synthImageIds.length > 0
        ? synthImageIds
        : undefined;
    const input = {
      idea: trimmed,
      ...value,
      ...(synthIds ? { synthesizeWithAssetIds: synthIds } : {}),
    };
    setSubmitting("idea");
    setFormError(null);
    try {
      const job = await api<Job>("/api/v1/generations/idea-drafts", {
        method: "POST",
        body: JSON.stringify({ requestId: requestKey(input), ...input }),
      });
      startFollowing();
      setIdeaJob(job);
      // 换了这条路，上一次推荐的选题就不再显示。
      if (!inProgress(topicJob)) setTopicJob(null);
      router.refresh();
    } catch (error) {
      setFormError(errorMessage(error));
    } finally {
      setSubmitting(null);
    }
  }

  async function startDraft() {
    if (submitting || blockedReason) return;
    if (!picked) {
      setFormError("请先选一个选题");
      return;
    }
    const topic = topicText.trim();
    if (!topic) {
      setFormError("拟写选题不能为空：可以改回原来的选题，或者换一个");
      return;
    }
    setSubmitting("draft");
    setFormError(null);
    try {
      // “拟写选题”没改就不传，成稿按候选本身的选题写。
      const synthIds =
        contentFormat === "short_video" && autoSynthesizeVideo && synthImageIds.length > 0
          ? synthImageIds
          : undefined;
      const input = {
        candidateId: picked.id,
        contentFormat,
        ...(topic !== picked.topic ? { topic } : {}),
        ...(synthIds ? { synthesizeWithAssetIds: synthIds } : {}),
      };
      const job = await api<Job>("/api/v1/generations/drafts", {
        method: "POST",
        body: JSON.stringify({ requestId: requestKey(input), ...input }),
      });
      startFollowing();
      setDraftJob(job);
      setStage("generating");
      router.refresh();
    } catch (error) {
      setFormError(errorMessage(error));
    } finally {
      setSubmitting(null);
    }
  }

  /** 用原请求重试：回到各自的进行中状态——单篇英文稿回到生成中弹窗，其余回到表单。 */
  async function retry() {
    if (submitting || !failedJob) return;
    setSubmitting("retry");
    setRetryError(null);
    try {
      const job = await api<Job>(`/api/v1/generations/${failedJob.id}/retry`, { method: "POST" });
      startFollowing();
      if (job.type === "draft") {
        setDraftJob(job);
        setStage("generating");
      } else if (job.type === "idea_draft") {
        setIdeaJob(job);
        setStage("form");
      } else {
        setTopicJob(job);
        setStage("form");
      }
    } catch (error) {
      setRetryError(errorMessage(error));
    } finally {
      setSubmitting(null);
    }
  }

  const factLabel = catalog ? `v${catalog.factVersion.versionNo}` : "—";
  const writingBusy = ideaBusy || draftBusy;

  return (
    <>
      <Button variant="outline" onClick={show}>
        Hydrogen AI 创建
      </Button>

      {open && stage === "form" ? (
        <AppDialog
          open
          onOpenChange={(next) => {
            if (!next) close();
          }}
          title="Hydrogen AI 创建"
          className="sm:max-w-[700px]"
          footerLeft={
            <Button variant="outline" onClick={close}>
              取消
            </Button>
          }
          footer={
            <>
              {idea.trim() === "" ? (
                <Button
                  variant="outline"
                  onClick={() => setIdea(contentFormat === "short_video" ? EXAMPLE_VIDEO_IDEA : EXAMPLE_IDEA)}
                  disabled={writingBusy}
                >
                  填入示例
                </Button>
              ) : (
                <span title={blockedReason ?? undefined}>
                  <Button
                    onClick={startIdeaDraft}
                    disabled={writingBusy || blockedReason !== null || topicsBusy}
                    className={
                      ideaBusy
                        ? "bg-[#E1EBF8] text-[#374D66] hover:bg-[#E1EBF8] disabled:opacity-100"
                        : "disabled:opacity-100"
                    }
                  >
                    {ideaBusy
                      ? "Hydrogen 正在生成…"
                      : contentFormat === "short_video"
                        ? autoSynthesizeVideo
                          ? "生成文案分镜并合成短视频"
                          : "按想法生成视频文案与分镜"
                        : "按想法生成图文草稿"}
                  </Button>
                </span>
              )}
              <span title={blockedReason ?? (writingBusy ? "草稿生成完成后才能继续" : undefined)}>
                <Button
                  onClick={startTopics}
                  disabled={topicsBusy || blockedReason !== null || writingBusy}
                  className="disabled:opacity-100"
                >
                  {topicsBusy ? "正在生成候选…" : "推荐候选选题"}
                </Button>
              </span>
            </>
          }
        >
          <Notice>
            默认由 Hydrogen 结合生效产品事实 {factLabel} 生成英文文案
            {contentFormat === "short_video" ? "与 9:16 竖屏短视频分镜脚本" : ""}。反馈或 GEO 证据可选。
          </Notice>

          <div className="flex flex-col gap-1.5">
            <Label className="text-[#284469]">创作形态</Label>
            <div className="grid gap-2.5 sm:grid-cols-2">
              <button
                type="button"
                onClick={() => setContentFormat("image_post")}
                className={cn(
                  "flex flex-col items-start gap-0.5 rounded-lg border px-3 py-2.5 text-left transition-colors",
                  contentFormat === "image_post"
                    ? "border-[#1677FF] bg-[#EAF3FF]"
                    : "border-border bg-card hover:border-[#9DBCE3]",
                )}
              >
                <span className="text-sm font-bold text-[#182D4B]">图文帖（Feed / FB / X）</span>
                <span className="text-xs text-[#516582]">生成英文标题、正文、话题标签与事实核验清单</span>
              </button>
              <button
                type="button"
                onClick={() => setContentFormat("short_video")}
                className={cn(
                  "flex flex-col items-start gap-0.5 rounded-lg border px-3 py-2.5 text-left transition-colors",
                  contentFormat === "short_video"
                    ? "border-[#1677FF] bg-[#EAF3FF]"
                    : "border-border bg-card hover:border-[#9DBCE3]",
                )}
              >
                <span className="text-sm font-bold text-[#182D4B]">短视频文案 + 分镜（Reels / Story）</span>
                <span className="text-xs text-[#516582]">
                  生成发布文案 + 前 3 秒钩子、逐镜花字/口播脚本，可顺带合成 9:16 MP4
                </span>
              </button>
            </div>
          </div>

          {contentFormat === "short_video" && imageAssets.length > 0 ? (
            <div className="flex flex-col gap-2 rounded-lg border border-[#D5E4FA] bg-[#F7FAFF] p-3">
              <Label className="font-normal text-[#182D4B]">
                <Checkbox
                  checked={autoSynthesizeVideo}
                  onCheckedChange={(checked) => setAutoSynthesizeVideo(checked === true)}
                />
                生成分镜后顺带用已授权产品图合成 9:16 预览短视频（MP4，也可到编辑页微调分镜后再合成）
              </Label>
              {autoSynthesizeVideo ? (
                <div className="flex flex-wrap gap-2 pt-1">
                  {imageAssets.slice(0, 6).map((asset) => {
                    const selected = synthImageIds.includes(asset.id);
                    return (
                      <button
                        key={asset.id}
                        type="button"
                        onClick={() =>
                          setSynthImageIds((curr) =>
                            curr.includes(asset.id)
                              ? curr.length > 1
                                ? curr.filter((id) => id !== asset.id)
                                : curr
                              : [...curr, asset.id],
                          )
                        }
                        className={cn(
                          "relative size-14 overflow-hidden rounded-md border-2 transition-colors",
                          selected ? "border-[#1677FF]" : "border-transparent opacity-60",
                        )}
                        title={asset.licenseSource}
                      >
                        {/* biome-ignore lint/performance/noImgElement: 授权素材缩略图 */}
                        <img src={asset.url} alt="" className="size-full object-cover" />
                      </button>
                    );
                  })}
                </div>
              ) : null}
            </div>
          ) : null}

          <Field label="关键词" htmlFor="ai-keywords">
            <Input id="ai-keywords" value={keywords} onChange={(event) => setKeywords(event.target.value)} />
          </Field>

          <Field label="创作想法（可直接生成草稿或分镜）" htmlFor="ai-idea">
            <Textarea
              id="ai-idea"
              value={idea}
              rows={3}
              maxLength={500}
              placeholder={
                contentFormat === "short_video"
                  ? "例如：做一个 12 秒面向美国旅行者的竖屏短视频，前 3 秒切入双手解放记录灵感，引导点击短链"
                  : "例如：写一篇面向美国用户的英文推广帖，介绍会议记录场景"
              }
              onChange={(event) => setIdea(event.target.value)}
            />
          </Field>
          {seedNote ? <p className="text-[#516582]">{seedNote}</p> : null}

          <Field label="可选证据类型" htmlFor="ai-evidence-kind">
            <Select
              id="ai-evidence-kind"
              value={evidenceKind}
              onChange={(event) => {
                setEvidenceKind(event.target.value);
                if (event.target.value === NO_EVIDENCE) setCitedCode(null);
                setFormError(null);
              }}
            >
              <option value={NO_EVIDENCE}>不引用</option>
              {evidenceKinds.map((kind) => (
                <option key={kind} value={kind}>
                  {EVIDENCE_KIND_LABELS[kind]}
                </option>
              ))}
            </Select>
          </Field>

          <Field label="证据 URL（可选）" htmlFor="ai-evidence-url">
            <Input
              id="ai-evidence-url"
              type="url"
              value={evidenceUrl}
              maxLength={500}
              disabled={evidenceKind === NO_EVIDENCE}
              className="disabled:opacity-100"
              onChange={(event) => setEvidenceUrl(event.target.value)}
            />
          </Field>

          <Field label="证据摘要" htmlFor="ai-evidence-summary">
            <Textarea
              id="ai-evidence-summary"
              value={evidenceSummary}
              rows={3}
              maxLength={300}
              disabled={evidenceKind === NO_EVIDENCE}
              className="disabled:opacity-100"
              onChange={(event) => setEvidenceSummary(event.target.value)}
            />
          </Field>

          <Label className="font-normal">
            <Checkbox
              checked={evidenceVerified}
              disabled={evidenceKind === NO_EVIDENCE}
              onCheckedChange={(checked) => setEvidenceVerified(checked === true)}
            />
            已人工核对所填证据
          </Label>
          {citedCode && evidenceKind !== NO_EVIDENCE ? (
            <p className="text-[#516582]">
              证据栏带入的是监测证据 {citedCode} 的内容。请核对它确实支持这次选题，再勾选上面的确认。
            </p>
          ) : null}

          {topicExpired || ideaExpired ? (
            <p className="text-[#516582]">生成时间较长，仍在处理。可以关闭弹窗，完成后会在这里提示。</p>
          ) : null}
          {formError ? (
            <p role="alert" className="text-[#BF2930]">
              {formError}
            </p>
          ) : null}
          {quota ? (
            <p className="text-[#516582]">
              今日已用 {quota.used} / {quota.limit} 次
            </p>
          ) : null}
        </AppDialog>
      ) : null}

      {open && stage === "candidates" ? (
        <AppDialog
          open
          onOpenChange={(next) => {
            if (!next) close();
          }}
          title="确认 AI 候选选题"
          className="sm:max-w-[680px]"
          footerLeft={
            <Button variant="outline" onClick={close}>
              取消
            </Button>
          }
          footer={
            candidates.length === 0 ? (
              <Button
                onClick={() => {
                  // 没有可用的选题：回到表单换关键词再来一次。
                  setTopicJob(null);
                  setStage("form");
                }}
              >
                换关键词再试
              </Button>
            ) : (
              <Button onClick={startDraft} disabled={draftBusy || picked?.status !== "proposed"}>
                {draftBusy ? "正在提交…" : "确认并生成"}
              </Button>
            )
          }
        >
          <Notice>
            候选来自生效产品事实{factLabel}和关键词 {splitKeywords(keywords).join(", ")}
          </Notice>
          {candidates.length === 0 ? (
            <p role="alert" className="text-[#8E302A]">
              这次没有生成可用的选题。
            </p>
          ) : (
            <RadioGroup
              value={pickedId ?? ""}
              onValueChange={(value) => {
                const candidate = candidates.find((item) => item.id === value);
                if (!candidate) return;
                setPickedId(candidate.id);
                setTopicText(candidate.topic);
              }}
            >
              {candidates.map((candidate) => (
                <Label key={candidate.id} className="items-start font-normal text-[#182D4B]">
                  <RadioGroupItem value={candidate.id} disabled={candidate.status !== "proposed"} />
                  <span className="flex min-w-0 flex-col gap-0.5">
                    <span className="font-medium">{candidate.topic}</span>
                    <span className="text-[13px] text-[#516582]">{candidate.reason}</span>
                  </span>
                </Label>
              ))}
            </RadioGroup>
          )}
          <Field label="拟写选题" htmlFor="ai-topic">
            <Input
              id="ai-topic"
              value={topicText}
              maxLength={LIMITS.topic}
              onChange={(event) => {
                setTopicText(event.target.value);
                setFormError(null);
              }}
            />
          </Field>
          {formError ? (
            <p role="alert" className="text-[#BF2930]">
              {formError}
            </p>
          ) : null}
        </AppDialog>
      ) : null}

      {open && stage === "generating" && draftJob ? (
        <GeneratingDialog job={draftJob} expired={draftExpired} title="正在生成单篇英文稿" onClose={close} />
      ) : null}

      {open && stage === "failed" && failedJob ? (
        <GenerationFailureDialog
          job={failedJob}
          retryError={retryError}
          retrying={submitting === "retry"}
          onRetry={retry}
          onClose={close}
        />
      ) : null}
    </>
  );
}
