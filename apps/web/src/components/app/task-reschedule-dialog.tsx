"use client";

// 改期 / 切换方式（交互原型 MVP.reschedule）：用一份新计划替代还没开始的旧任务（PRD 3.4.8、4.4）。
// 这等于重新确认一次发布，所以时间、方式和核对清单都要重填；
// 旧任务确实没发由服务端再查一遍（PRD 3.5.3），这里只负责把选择收齐。

import type { ChannelAccountView, PublishTaskView } from "@geo-platform/core";
import { ACCOUNT_TIME_ZONE, type PublishMode } from "@geo-platform/shared";
import { useRef, useState } from "react";
import { AppDialog } from "@/components/app/app-dialog";
import { Notice } from "@/components/app/notice";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { ApiError, api, errorDetails, errorMessage, type Jsonified } from "@/lib/api-client";
import { generateUuid } from "@/lib/request-key";
import {
  formatUtcTime,
  formatZoneOffset,
  resolveWallTime,
  splitDateTimeLocal,
  type TimeResolution,
  toDateTimeLocal,
} from "@/lib/schedule-time";

type ScheduleType = "now" | "at";
type Ambiguity = "" | "earlier" | "later";
type Schedule =
  | { type: "now" }
  | { type: "at"; localDate: string; localTime: string; ambiguity?: "earlier" | "later" };

/**
 * 夏令时重复时点的选择。默认“按实际时点校验”：真遇到出现两次的当地时间时，
 * 系统不替员工决定，要求在这里明确选较早或较晚（PRD 4.6）。
 */
const AMBIGUITY_OPTIONS: ReadonlyArray<{ value: Ambiguity; label: string }> = [
  { value: "", label: "按实际时点校验" },
  { value: "earlier", label: "较早的一次" },
  { value: "later", label: "较晚的一次" },
];

/** 当地时间能不能定下一个时刻：唯一的可以直接用；出现两次的要选了较早或较晚才算。 */
function isSettled(resolution: TimeResolution, ambiguity: Ambiguity): boolean {
  return resolution.kind === "unique" || (resolution.kind === "ambiguous" && ambiguity !== "");
}

/** 当地时间填得不对时的说明，按原因说清楚该怎么改。 */
function timeProblemMessage(resolution: TimeResolution | null): string {
  if (!resolution) return "请填写账号所在地的发布时间。";
  if (resolution.kind === "past") return "该当地时间已过去。请选择未来的时间。";
  if (resolution.kind === "invalid") return "这个当地时间不存在（可能是夏令时切换），请换一个时间。";
  return "这个当地时间因夏令时切换会出现两次，请在“夏令时重复时点”里选较早或较晚的一次。";
}

interface RescheduleDialogProps {
  /** 任务由页面直接传进来（不是接口返回的 JSON），时间是 Date */
  task: PublishTaskView;
  /** 发布账号；没配置时为空，此时只能选人工发帖 */
  account: ChannelAccountView | null;
  /** 关掉弹窗，或提交被服务端拒绝之后由页面处理 */
  onDone: () => void;
  /** 新计划已建立：转到新任务的详情页 */
  onRescheduled: (newTaskId: string) => void;
}

export function RescheduleDialog({ task, account, onDone, onRescheduled }: RescheduleDialogProps) {
  const isStory = task.placement === "story" || task.storySemiAuto;
  const apiAdmitted = account?.apiStatus === "admitted" && !isStory;
  const manualEnabled = account?.manualEnabled === true;
  const [mode, setMode] = useState<PublishMode>(() =>
    task.publishMode === "api" && !apiAdmitted ? "manual" : task.publishMode,
  );
  const [scheduleType, setScheduleType] = useState<ScheduleType>(() =>
    task.localDate && task.localTime ? "at" : "now",
  );
  const [localTime, setLocalTime] = useState(() =>
    task.localDate && task.localTime
      ? `${task.localDate}T${task.localTime}`
      : toDateTimeLocal(new Date(), task.timezone),
  );
  const [ambiguity, setAmbiguity] = useState<Ambiguity>("");
  const [factsReviewed, setFactsReviewed] = useState(false);
  const [assetsReviewed, setAssetsReviewed] = useState(false);
  const [wordingFlagged, setWordingFlagged] = useState(false);
  const [note, setNote] = useState("");
  const [blockerFound, setBlockerFound] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [timeProblem, setTimeProblem] = useState(false);
  const [pending, setPending] = useState(false);
  // 同一份表单重复提交用同一个请求号：网络超时后再点一次不会建出两个任务。
  const requestId = useRef(generateUuid());
  const timeRef = useRef<HTMLInputElement>(null);

  const wall = scheduleType === "at" ? splitDateTimeLocal(localTime) : null;
  const resolution = wall ? resolveWallTime(wall.localDate, wall.localTime) : null;
  const chosenInstant =
    resolution?.kind === "unique"
      ? resolution.utc
      : resolution?.kind === "ambiguous" && ambiguity
        ? ambiguity === "earlier"
          ? resolution.earlier
          : resolution.later
        : null;

  function resetProblem() {
    setError(null);
    setTimeProblem(false);
  }

  async function submit() {
    if (pending) return;
    resetProblem();
    if (blockerFound) {
      setError("存在必须修正的事实错误、隐私或禁止事项，不能确认发布。请先修改稿件。");
      return;
    }
    if (!factsReviewed || !assetsReviewed) {
      setError("请先完成核验，再确认新计划");
      return;
    }
    if (wordingFlagged && !note.trim()) {
      setError("存在需人工确认的营销措辞或外链时，请填写核对依据");
      return;
    }
    let schedule: Schedule;
    if (scheduleType === "now") {
      schedule = { type: "now" };
    } else if (!wall || !resolution || !isSettled(resolution, ambiguity)) {
      // 还没填完整、已经过去或不存在的时刻要改；出现两次的必须先选较早还是较晚。
      setTimeProblem(true);
      timeRef.current?.focus();
      return;
    } else {
      schedule = {
        type: "at",
        localDate: wall.localDate,
        localTime: wall.localTime,
        ...(ambiguity && resolution.kind === "ambiguous" ? { ambiguity } : {}),
      };
    }
    setPending(true);
    try {
      const created = await api<Jsonified<PublishTaskView>>(`/api/v1/tasks/${task.id}/reschedule`, {
        method: "POST",
        body: JSON.stringify({
          requestId: requestId.current,
          publishMode: mode,
          schedule,
          checklist: {
            // 锁定的文案在页面上原样可见、不会再变；这里重新核验的是事实、素材与风险。
            copyReviewed: true,
            factsReviewed,
            assetsReviewed,
            riskReviewed: assetsReviewed,
            wordingFlagged,
            note: note.trim(),
            blockerFound: false,
          },
        }),
      });
      onRescheduled(created.id);
    } catch (cause) {
      if (cause instanceof ApiError && errorDetails(cause)?.kind === "ambiguous") {
        setTimeProblem(true);
        timeRef.current?.focus();
      } else setError(errorMessage(cause));
    } finally {
      setPending(false);
    }
  }

  return (
    <AppDialog
      open
      onOpenChange={(next) => {
        if (!next && !pending) onDone();
      }}
      title="确认新计划并替代旧任务"
      footerLeft={
        <Button variant="outline" onClick={onDone} disabled={pending}>
          取消
        </Button>
      }
      footer={
        <Button onClick={submit} disabled={pending}>
          {pending ? "提交中…" : "核对计划"}
        </Button>
      }
    >
      <Notice>
        锁定 {task.contentCode} v{task.version.versionNo} · {task.account.displayName} · {task.account.handle}
      </Notice>
      {!apiAdmitted ? <Notice tone="warning">自动发布待准入。当前开放人工发布。</Notice> : null}

      <div className="grid gap-4 sm:grid-cols-2">
        <div className="flex flex-col gap-1">
          <Label htmlFor="reschedule-mode">发布方式</Label>
          <Select
            id="reschedule-mode"
            value={mode}
            onChange={(event) => {
              setMode(event.target.value as PublishMode);
              resetProblem();
            }}
          >
            <option value="manual" disabled={!manualEnabled}>
              人工发帖
            </option>
            <option value="api" disabled={!apiAdmitted}>
              官方 API
            </option>
          </Select>
        </div>
        <div className="flex flex-col gap-1">
          <Label htmlFor="reschedule-type">执行时间</Label>
          <Select
            id="reschedule-type"
            value={scheduleType}
            onChange={(event) => {
              setScheduleType(event.target.value as ScheduleType);
              resetProblem();
            }}
          >
            <option value="now">立即</option>
            <option value="at">定时</option>
          </Select>
        </div>
      </div>

      {scheduleType === "at" ? (
        <>
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="flex flex-col gap-1">
              <Label htmlFor="reschedule-time">当地时间（定时必填）</Label>
              <Input
                ref={timeRef}
                id="reschedule-time"
                type="datetime-local"
                value={localTime}
                aria-invalid={timeProblem}
                onChange={(event) => {
                  setLocalTime(event.target.value);
                  resetProblem();
                }}
              />
            </div>
            <div className="flex flex-col gap-1">
              <Label htmlFor="reschedule-zone">账号时区</Label>
              {/* 排期按账号所在地的当地时间算（PRD 4.6）。时区跟着账号走，这里只展示，所以只有一项。 */}
              <Select id="reschedule-zone" value={task.timezone} onChange={() => {}}>
                <option value={task.timezone}>{task.timezone}</option>
              </Select>
            </div>
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="flex flex-col gap-1">
              <Label htmlFor="reschedule-ambiguity">夏令时重复时点</Label>
              <Select
                id="reschedule-ambiguity"
                value={ambiguity}
                onChange={(event) => {
                  setAmbiguity(event.target.value as Ambiguity);
                  resetProblem();
                }}
              >
                {AMBIGUITY_OPTIONS.map((option) => (
                  <option key={option.value || "auto"} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </Select>
            </div>
          </div>
          {chosenInstant ? (
            <p className="text-[13px] text-[#506B87]">
              {ACCOUNT_TIME_ZONE} · {formatUtcTime(chosenInstant)} UTC（{formatZoneOffset(chosenInstant)}）
            </p>
          ) : null}
          {timeProblem ? (
            <div
              role="alert"
              className="flex flex-col gap-2 rounded-md border border-[#F0C9BC] bg-[#FFF0EC] p-3"
            >
              <p className="text-[13px] text-[#9A3927]">{timeProblemMessage(resolution)}</p>
              <div>
                <Button
                  variant="outline"
                  size="sm"
                  className="w-fit border-[#D5E2EF] bg-card text-[#23476C]"
                  onClick={() => timeRef.current?.focus()}
                >
                  修正时间
                </Button>
              </div>
            </div>
          ) : null}
        </>
      ) : null}

      <div className="flex flex-col gap-2">
        <Label className="font-normal">
          <Checkbox checked={factsReviewed} onCheckedChange={(value) => setFactsReviewed(value === true)} />
          已核验关键产品事实及来源
        </Label>
        <Label className="font-normal">
          <Checkbox checked={assetsReviewed} onCheckedChange={(value) => setAssetsReviewed(value === true)} />
          已核验图片许可、内容合规与隐私
        </Label>
        <Label className="font-normal">
          <Checkbox checked={wordingFlagged} onCheckedChange={(value) => setWordingFlagged(value === true)} />
          存在需人工确认的营销措辞或外链
        </Label>
        <div className="flex flex-col gap-1">
          <Label htmlFor="reschedule-note">可确认项核对依据</Label>
          <Textarea
            id="reschedule-note"
            rows={3}
            maxLength={300}
            value={note}
            onChange={(event) => {
              setNote(event.target.value);
              resetProblem();
            }}
          />
        </div>
        <Label className="font-normal">
          <Checkbox checked={blockerFound} onCheckedChange={(value) => setBlockerFound(value === true)} />
          存在必须修正的事实错误、隐私或禁止事项
        </Label>
      </div>

      {error ? (
        <div role="alert" className="flex flex-col gap-2 rounded-md border border-[#F2C4BB] bg-[#FFF0ED] p-3">
          <p className="text-[#A72E22]">{error}</p>
          <div>
            <Button
              variant="outline"
              size="sm"
              className="w-fit border-[#D5E2EF] bg-card text-[#23476C]"
              onClick={() => setError(null)}
            >
              返回修改
            </Button>
          </div>
        </div>
      ) : null}
    </AppDialog>
  );
}
