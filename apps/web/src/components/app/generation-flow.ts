// 生成任务在页面上的几条判断，不依赖页面，单独放一个文件方便测试。
// “AI 创建”弹窗只负责把状态接上去；规则都写在这里。

/** 弹窗停在哪一步 */
export type AiCreateStage = "form" | "candidates" | "generating" | "failed";

/** 弹窗是因为什么打开的：员工手动点开的，或者从监测页带着证据进来的 */
export type OpenedBy = "manual" | "citation";

/** 只用到任务的状态，所以测试里不必拼出完整的任务 */
type StatusLike = { status: string } | null;

/** 任务在排队或生成中 */
export function inProgress(job: StatusLike): boolean {
  return job !== null && (job.status === "queued" || job.status === "running");
}

/** 三种任务里排在最前的那一个失败的；都没有失败就是 null */
export function failedOf<T extends StatusLike>(slots: { draftJob: T; ideaJob: T; topicJob: T }): T | null {
  return [slots.draftJob, slots.ideaJob, slots.topicJob].find((job) => job?.status === "failed") ?? null;
}

/**
 * 手动打开弹窗时，按手头的任务停在哪一步：
 * 成稿在生成就接着看进度，推荐完了就接着挑选题，有失败的就先让人处理失败。
 */
export function stageOnOpen(slots: {
  draftJob: StatusLike;
  ideaJob: StatusLike;
  topicJob: StatusLike;
}): AiCreateStage {
  if (inProgress(slots.draftJob)) return "generating";
  if (slots.topicJob?.status === "succeeded") return "candidates";
  return failedOf(slots) ? "failed" : "form";
}

/**
 * 一笔任务刚结束，员工点提示条上的按钮来看它：停在哪一步。
 * 失败的看“生成失败”（能用原请求重试），推荐完成的挑选题。
 * 成稿不在这个弹窗里看：它已经存成待确认的 AI 稿，提示条的按钮直接进编辑页。
 */
export function stageOfResult(job: { type: string; status: string }): AiCreateStage | null {
  if (job.status === "failed") return "failed";
  return job.type === "topic" && job.status === "succeeded" ? "candidates" : null;
}

/**
 * 点“取消”之后弹窗去哪。弹窗是因为带着证据才打开的，而员工只是中途来看某一笔任务的结果
 * （“生成失败”“确认候选”），就回到证据表单：带进来的证据和填到一半的内容都还在，
 * 等员工自己关掉表单才算结束。其余情况都是关掉弹窗。
 */
export function cancelGoesTo(openedBy: OpenedBy, stage: AiCreateStage): "form" | "close" {
  return openedBy === "citation" && stage !== "form" ? "form" : "close";
}

/**
 * 生成进度要不要接管弹窗（把弹窗切到生成中、候选或失败）。
 *
 * 只有员工手动点开的弹窗才跟着当天的任务走。从监测页带着证据进来的那次，员工是来用这条证据的，
 * 当天遗留的任务不能把它挤掉，否则带入的证据就丢了；这些任务的进展改成弹一条提示，
 * 由员工决定什么时候去看，看完回到表单（见 cancelGoesTo）。
 *
 * 接不接管的弹窗都照常查询进度，区别只在结果出来时是切弹窗，还是弹提示。
 */
export function followsJobs(open: boolean, openedBy: OpenedBy): boolean {
  return open && openedBy === "manual";
}
