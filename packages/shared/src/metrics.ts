import type { TaskStatus } from "./publish.ts";

export type Rate = number | null;

/** 比率转百分比，保留一位小数。零分母返回 null，由展示层显示「无有效样本 / —」。 */
export function toPercent(rate: Rate): number | null {
  if (rate === null) return null;
  return Math.round(rate * 1000) / 10;
}

function rate(numerator: number, denominator: number): Rate {
  return denominator > 0 ? numerator / denominator : null;
}

/** 把“百分比之差”直接按整数分子分母计算，避免浮点误差；单位是百分点。 */
function percentagePointDelta(aNum: number, aDen: number, bNum: number, bDen: number): number | null {
  if (aDen <= 0 || bDen <= 0) return null;
  return Math.round((bNum / bDen - aNum / aDen) * 100 * 10) / 10;
}

export interface MentionCounts {
  /** 有效回答 */
  valid: number;
  /** 正常未触发 */
  notTriggered: number;
  failed: number;
  notExecuted: number;
  /** 有效回答中提及已审核目标实体的数量；同回答同指标只计一次 */
  mentions: number;
}

export interface MentionSummary {
  plannedSlots: number;
  /** MET-AI-01 提及率 */
  mentionRate: Rate;
  /** MET-AI-04 触发率 */
  triggerRate: Rate;
  /** MET-AI-05 样本有效率 */
  sampleValidityRate: Rate;
}

export function summarizeMentions(counts: MentionCounts): MentionSummary {
  const plannedSlots = counts.valid + counts.notTriggered + counts.failed + counts.notExecuted;
  return {
    plannedSlots,
    mentionRate: rate(counts.mentions, counts.valid),
    triggerRate: rate(counts.valid, counts.valid + counts.notTriggered),
    sampleValidityRate: rate(counts.valid, plannedSlots),
  };
}

export interface MentionPeriod {
  questionCount: number;
  valid: number;
  mentions: number;
}

export interface MentionComparison {
  baselineRate: Rate;
  recheckRate: Rate;
  /** 本期百分比减基线百分比，单位百分点 */
  deltaPp: number | null;
  comparable: boolean;
  insufficientSample: boolean;
  notes: string[];
}

export interface MentionComparisonOptions {
  /** 问题版本、地区、语言、入口、联网等采样条件是否一致 */
  sameConditions: boolean;
  /** 每期最少有效回答数，低于此值标“样本不足”。PRD 规定单题单次样本必标不足，故下限为 2。 */
  minValidAnswersPerPeriod?: number;
}

/**
 * 同口径复测的前后对比。它只描述差值，不输出“优化成功”结论。
 */
export function compareMentionPeriods(
  baseline: MentionPeriod,
  recheck: MentionPeriod,
  options: MentionComparisonOptions,
): MentionComparison {
  const baselineRate = rate(baseline.mentions, baseline.valid);
  const recheckRate = rate(recheck.mentions, recheck.valid);
  const notes: string[] = [];

  if (!options.sameConditions) notes.push("采样条件改变，不可比");

  const minimum = Math.max(2, options.minValidAnswersPerPeriod ?? 2);
  const insufficientSample =
    baseline.questionCount < 1 || baseline.valid < minimum || recheck.valid < minimum;
  if (insufficientSample) notes.push("样本不足，仅供观察");

  if (baselineRate === null || recheckRate === null) notes.push("无有效样本");

  const comparable = options.sameConditions && baselineRate !== null && recheckRate !== null;

  return {
    baselineRate,
    recheckRate,
    deltaPp: comparable
      ? percentagePointDelta(baseline.mentions, baseline.valid, recheck.mentions, recheck.valid)
      : null,
    comparable,
    insufficientSample,
    notes,
  };
}

/** MET-PUB-01 发布成功率：成功 /（成功 + 最终失败）。 */
export function publishSuccessRate(succeeded: number, finalFailed: number): Rate {
  return rate(succeeded, succeeded + finalFailed);
}

/** 首页计数按任务当前状态归类（PRD 4.5）。一个稿件关联多个任务时逐任务计数。 */
export interface HomeCounters {
  /** 待执行、待人工发布 */
  pendingPublish: number;
  /** 有有效、已核验成功回执 */
  published: number;
  /** 失败、暂停待复核、待对账 */
  abnormal: number;
}

export function countHomeTasks(
  tasks: readonly { status: TaskStatus; successRevoked?: boolean }[],
): HomeCounters {
  const counters: HomeCounters = { pendingPublish: 0, published: 0, abnormal: 0 };
  for (const task of tasks) {
    switch (task.status) {
      case "pending":
      case "pending_manual":
        counters.pendingPublish += 1;
        break;
      case "succeeded":
        // 错误成功记录撤销后不计。
        if (!task.successRevoked) counters.published += 1;
        break;
      case "failed":
      case "paused":
      case "reconciling":
        counters.abnormal += 1;
        break;
      default:
        break;
    }
  }
  return counters;
}
