// 状态标签：浅色圆角底加同色文字。哪些状态用哪种颜色在这里统一决定，
// 页面上只管传状态，避免同一个状态在各处颜色不一样。
import {
  CREATOR_STATUS_LABELS,
  type CreatorStatus,
  TASK_STATUS_LABELS,
  type TaskStatus,
  VERSION_STATUS_LABELS,
  type VersionStatus,
} from "@geo-platform/shared";
import { cn } from "cn";

export type PillTone = "info" | "success" | "danger" | "neutral";

const TONES: Record<PillTone, string> = {
  info: "bg-[#EAF2FF] text-[#1157A3]",
  success: "bg-[#E6F3EC] text-[#146B49]",
  danger: "bg-[#FFECE8] text-[#A42C25]",
  neutral: "bg-muted text-[#516582]",
};

export function StatusPill({ tone, children }: { tone: PillTone; children: string }) {
  return (
    <span
      className={cn(
        "inline-block rounded-full px-2.5 py-0.5 text-xs leading-5 font-medium whitespace-nowrap",
        TONES[tone],
      )}
    >
      {children}
    </span>
  );
}

/** 任务状态的颜色：没发出去的是蓝，成功是绿，对账、失败、暂停是红，其余中性。 */
export function taskPill(status: TaskStatus) {
  const tone: PillTone =
    status === "succeeded"
      ? "success"
      : ["reconciling", "failed", "paused"].includes(status)
        ? "danger"
        : ["cancelled", "superseded"].includes(status)
          ? "neutral"
          : "info";
  return <StatusPill tone={tone}>{TASK_STATUS_LABELS[status]}</StatusPill>;
}

/** 稿件版本的颜色：已确认是绿，已替代是灰，草稿和待确认是蓝。 */
export function versionPill(status: VersionStatus, sourceType?: "manual" | "ai") {
  const label = status === "draft" && sourceType === "manual" ? "人工草稿" : VERSION_STATUS_LABELS[status];
  const tone: PillTone = status === "confirmed" ? "success" : status === "superseded" ? "neutral" : "info";
  return <StatusPill tone={tone}>{label}</StatusPill>;
}

/** 达人建联状态的颜色：还没联系是灰，邀约和回复是蓝，合作中是绿，已拒绝是红。 */
export function creatorPill(status: CreatorStatus) {
  const tone: PillTone =
    status === "collaborating"
      ? "success"
      : status === "declined"
        ? "danger"
        : status === "candidate"
          ? "neutral"
          : "info";
  return <StatusPill tone={tone}>{CREATOR_STATUS_LABELS[status]}</StatusPill>;
}
