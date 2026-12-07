"use client";

// 发布设置（交互原型 03.04）：账号、发布时间（立即 / 定时）、发布方式，和编辑器在同一页。
// 定时按账号所在地的当地时间填写；夏令时造成出现两次的时刻由员工明确选较早还是较晚。

import type { ChannelAccountView } from "@geo-platform/core";
import { ACCOUNT_TIME_ZONE } from "@geo-platform/shared";
import type { RefObject } from "react";
import { Panel } from "@/components/app/panel";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { formatUtcTime, formatZoneOffset, type TimeResolution } from "@/lib/schedule-time";

interface PublishSettingsProps {
  account: ChannelAccountView;
  mode: "manual" | "api";
  onModeChange: (mode: "manual" | "api") => void;
  scheduleType: "now" | "at";
  onScheduleTypeChange: (type: "now" | "at") => void;
  localTime: string;
  onLocalTimeChange: (value: string) => void;
  resolution: TimeResolution;
  ambiguity: "earlier" | "later" | null;
  onAmbiguityChange: (value: "earlier" | "later" | null) => void;
  /** 点了“确认发布”但时间还没填对：把红框显示出来 */
  timeErrorVisible: boolean;
  inputRef: RefObject<HTMLInputElement | null>;
}

export function PublishSettings({
  account,
  mode,
  onModeChange,
  scheduleType,
  onScheduleTypeChange,
  localTime,
  onLocalTimeChange,
  resolution,
  ambiguity,
  onAmbiguityChange,
  timeErrorVisible,
  inputRef,
}: PublishSettingsProps) {
  const apiAdmitted = account.apiStatus === "admitted";
  // 已经过去、不存在的时刻直接提示；出现两次的在员工选定之前提示；
  // 还没填完的只在点过“确认发布”之后才提示。
  const timeProblem =
    resolution.kind === "past" || resolution.kind === "invalid"
      ? true
      : resolution.kind === "ambiguous"
        ? ambiguity === null
        : timeErrorVisible && resolution.kind !== "unique";
  const chosenInstant =
    resolution.kind === "unique"
      ? resolution.utc
      : resolution.kind === "ambiguous"
        ? ambiguity === "earlier"
          ? resolution.earlier
          : ambiguity === "later"
            ? resolution.later
            : null
        : null;

  return (
    <Panel
      label="发布设置"
      title={<span className="text-xl font-bold text-[#172E4B]">发布设置</span>}
      className="border-[#CCDCEC]"
    >
      <div className="flex flex-col gap-4">
        <div>
          <p className="text-sm text-[#223E5D]">
            {account.displayName} · {account.manualEnabled ? "获准图文账号" : "未开通人工发帖"}
          </p>
          <p className="mt-0.5 text-[13px] text-[#506B87]">
            {account.market} / {account.language} · 自然分发
          </p>
        </div>

        <fieldset className="flex min-w-0 flex-col gap-2">
          <legend className="text-sm font-bold text-[#203B57]">发布时间</legend>
          <div className="flex gap-2">
            {(["now", "at"] as const).map((type) => {
              const selected = scheduleType === type;
              return (
                <button
                  key={type}
                  type="button"
                  aria-pressed={selected}
                  onClick={() => onScheduleTypeChange(type)}
                  className={`h-9 w-20 rounded-md border text-sm font-bold transition-colors ${
                    selected
                      ? "border-[#1668DC] bg-[#1668DC] text-white"
                      : "border-[#D5E2EF] bg-card text-[#23476C] hover:bg-[#F1F6FC]"
                  }`}
                >
                  {type === "now" ? "立即" : "定时"}
                </button>
              );
            })}
          </div>
          {scheduleType === "now" ? (
            <p className="text-[13px] text-[#506B87]">
              {mode === "manual" ? "确认后进入待人工发布。" : "确认后到时间自动执行。"}
            </p>
          ) : (
            <div className="flex flex-col gap-2">
              <Input
                ref={inputRef}
                aria-label="定时的当地时间"
                value={localTime}
                onChange={(event) => onLocalTimeChange(event.target.value)}
                placeholder="YYYY/MM/DD HH:mm"
                maxLength={16}
                className="w-[276px] max-w-full font-bold text-[#23476C]"
                aria-invalid={timeProblem}
              />
              {chosenInstant ? (
                <p className="text-[13px] text-[#506B87]">
                  {ACCOUNT_TIME_ZONE} · {formatUtcTime(chosenInstant)} UTC
                </p>
              ) : resolution.kind !== "ambiguous" ? (
                <p className="text-[13px] text-[#506B87]">
                  填账号当地时间，格式 2026/12/18 10:00（{ACCOUNT_TIME_ZONE}）。
                </p>
              ) : null}

              {resolution.kind === "ambiguous" ? (
                // 这个当地时间因夏令时切换出现两次，系统不替员工决定，由本人明确选一个。
                <RadioGroup
                  value={ambiguity ?? ""}
                  onValueChange={(value) => onAmbiguityChange(value as "earlier" | "later")}
                  className="gap-1.5 rounded-lg border border-[#DBE7F8] bg-[#F1F7FF] p-3"
                  aria-label="这个当地时间出现两次，选择按哪一个发布"
                >
                  <p className="text-sm text-foreground">
                    这个当地时间因夏令时切换会出现两次，请选择按哪一个发布：
                  </p>
                  {(["earlier", "later"] as const).map((which) => {
                    const instant = which === "earlier" ? resolution.earlier : resolution.later;
                    if (!instant) return null;
                    return (
                      <Label key={which} className="font-normal">
                        <RadioGroupItem value={which} />
                        <span>
                          {which === "earlier" ? "较早的一次" : "较晚的一次"}
                          <span className="block text-xs text-[#506B87]">
                            {formatUtcTime(instant)} UTC（{formatZoneOffset(instant)}）
                          </span>
                        </span>
                      </Label>
                    );
                  })}
                </RadioGroup>
              ) : null}

              {timeProblem ? (
                <div className="flex flex-col gap-2 rounded-md border border-[#F0C9BC] bg-[#FFF0EC] p-3">
                  <p role="alert" className="text-[13px] text-[#9A3927]">
                    该当地时间已过去或存在夏令时歧义。请选择未来时间并明确当地偏移。
                  </p>
                  <div>
                    <Button
                      variant="outline"
                      size="sm"
                      className="border-[#D5E2EF] bg-card text-[#23476C]"
                      onClick={() => inputRef.current?.focus()}
                    >
                      修正时间
                    </Button>
                  </div>
                </div>
              ) : null}
            </div>
          )}
        </fieldset>

        <fieldset className="flex flex-col gap-2">
          <legend className="text-sm font-bold text-[#203B57]">发布方式</legend>
          <RadioGroup
            value={mode}
            onValueChange={(value) => onModeChange(value as "manual" | "api")}
            className="gap-1.5"
            aria-label="发布方式"
          >
            <Label className="font-normal text-[#223E5D]">
              <RadioGroupItem value="manual" disabled={!account.manualEnabled} />
              人工发帖
            </Label>
            <Label className="font-normal text-[#223E5D]">
              <RadioGroupItem value="api" disabled={!apiAdmitted} />
              自动发帖（API）
            </Label>
          </RadioGroup>
          <p className="text-xs text-[#506B87]">
            {apiAdmitted
              ? "官方 API 已准入，可以人工发帖，也可以自动发帖。"
              : "API 待准入，当前可用人工发帖。"}
          </p>
        </fieldset>
      </div>
    </Panel>
  );
}
