"use client";

// V4.11.6 多目标发布设置（交互原型 03.04 / P0 多平台与 Story 半自动扩展）：
// 支持同一稿件一次配置 1 个或多个目标（Instagram Feed / Story 贴纸半自动 / Reels、Facebook Page、X），
// 定时排期采用原生日期 + 时间选择器，按账号所在地（America/New_York）换算并保留夏令时重复时刻单选。

import type { ChannelAccountView } from "@geo-platform/core";
import {
  ACCOUNT_TIME_ZONE,
  PUBLISH_PLACEMENT_LABELS,
  type PublishPlacement,
  TRAFFIC_TYPE_LABELS,
  type TrafficType,
} from "@geo-platform/shared";
import type { RefObject } from "react";
import { Panel } from "@/components/app/panel";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { generateUuid } from "@/lib/request-key";
import { formatUtcTime, formatZoneOffset, resolveWallTime, type TimeResolution } from "@/lib/schedule-time";

export interface PublishTargetDraft {
  key: string;
  accountId: string;
  placement: PublishPlacement;
  publishMode: "manual" | "api";
  trafficType: TrafficType;
  scheduleType: "now" | "at";
  localDate: string;
  localTime: string;
  ambiguity: "earlier" | "later" | null;
}

export function placementsForPlatform(platform: string): readonly PublishPlacement[] {
  const p = platform.toLowerCase();
  if (p === "instagram") return ["feed", "story", "reels"];
  if (p === "facebook") return ["page_feed"];
  if (p === "x") return ["x_post"];
  return ["manual_entry"];
}

export function defaultPlacementForPlatform(platform: string): PublishPlacement {
  return placementsForPlatform(platform)[0] ?? "manual_entry";
}

export function resolveTargetSchedule(target: PublishTargetDraft): TimeResolution {
  if (target.scheduleType === "now") {
    return { kind: "unique", localDate: null, localTime: null, utc: null, earlier: null, later: null };
  }
  if (!target.localDate && !target.localTime) {
    return { kind: "empty", localDate: null, localTime: null, utc: null, earlier: null, later: null };
  }
  if (!target.localDate || !target.localTime) {
    return { kind: "incomplete", localDate: null, localTime: null, utc: null, earlier: null, later: null };
  }
  return resolveWallTime(target.localDate, target.localTime);
}

export function nextAvailableTargetPair(
  accounts: readonly ChannelAccountView[],
  existing: readonly PublishTargetDraft[],
): { account: ChannelAccountView; placement: PublishPlacement } | null {
  const used = new Set(existing.map((t) => `${t.accountId}:${t.placement}`));
  for (const acc of accounts) {
    for (const placement of placementsForPlatform(acc.platform)) {
      if (!used.has(`${acc.id}:${placement}`)) {
        return { account: acc, placement };
      }
    }
  }
  return null;
}

interface PublishSettingsProps {
  accounts: ChannelAccountView[];
  targets: PublishTargetDraft[];
  onTargetsChange: (next: PublishTargetDraft[]) => void;
  /** 已绑定主链接时按 sourceCode 展示各目标对应的 ?src= 短链预览 */
  derivedUrlByPlatform?: Record<string, string>;
  /** 点了“确认发布”但定时还没填对：把红框显示出来 */
  timeErrorVisible: boolean;
  firstDateInputRef: RefObject<HTMLInputElement | null>;
}

export function PublishSettings({
  accounts,
  targets,
  onTargetsChange,
  derivedUrlByPlatform = {},
  timeErrorVisible,
  firstDateInputRef,
}: PublishSettingsProps) {
  function patchTarget(key: string, patch: Partial<PublishTargetDraft>) {
    onTargetsChange(targets.map((item) => (item.key === key ? { ...item, ...patch } : item)));
  }

  function removeTarget(key: string) {
    if (targets.length <= 1) return;
    onTargetsChange(targets.filter((item) => item.key !== key));
  }

  const nextPair = nextAvailableTargetPair(accounts, targets);

  function addTarget() {
    if (!nextPair) return;
    onTargetsChange([
      ...targets,
      {
        key: generateUuid(),
        accountId: nextPair.account.id,
        placement: nextPair.placement,
        publishMode: "manual",
        trafficType: "organic",
        scheduleType: "now",
        localDate: "",
        localTime: "",
        ambiguity: null,
      },
    ]);
  }

  return (
    <Panel
      label="发布设置"
      title={
        <span className="text-xl font-bold text-[#172E4B]">
          发布设置{targets.length > 1 ? `（${targets.length} 个目标）` : ""}
        </span>
      }
      className="border-[#CCDCEC]"
    >
      <div className="flex flex-col gap-4">
        {targets.map((target, index) => {
          const account = accounts.find((a) => a.id === target.accountId) ?? accounts[0];
          if (!account) return null;
          const isStory = target.placement === "story";
          const apiAdmitted = account.apiStatus === "admitted" && !isStory;
          const placements = placementsForPlatform(account.platform);
          const resolution = resolveTargetSchedule(target);
          const timeProblem =
            target.scheduleType === "at" &&
            (resolution.kind === "past" || resolution.kind === "invalid"
              ? true
              : resolution.kind === "ambiguous"
                ? target.ambiguity === null
                : timeErrorVisible && resolution.kind !== "unique");

          const chosenInstant =
            resolution.kind === "unique"
              ? resolution.utc
              : resolution.kind === "ambiguous"
                ? target.ambiguity === "earlier"
                  ? resolution.earlier
                  : target.ambiguity === "later"
                    ? resolution.later
                    : null
                : null;

          const derivedUrl = derivedUrlByPlatform[account.platform.toLowerCase()] ?? null;

          return (
            <div
              key={target.key}
              className={`flex flex-col gap-3.5 ${
                targets.length > 1 ? "rounded-lg border border-[#D7E3F2] bg-[#F9FBFF] p-3.5" : ""
              }`}
            >
              {targets.length > 1 ? (
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-bold text-[#1D406B]">发布目标 #{index + 1}</span>
                  <button
                    type="button"
                    onClick={() => removeTarget(target.key)}
                    className="text-xs text-[#A42C25] hover:underline"
                  >
                    移除此目标
                  </button>
                </div>
              ) : null}

              <div className="flex flex-col gap-1.5">
                <Label htmlFor={`target-account-${target.key}`} className="text-xs font-bold text-[#203B57]">
                  发布账号 / 平台
                </Label>
                <select
                  id={`target-account-${target.key}`}
                  className="h-9 rounded-md border border-input bg-background px-2.5 text-sm font-medium text-[#172E4B]"
                  value={account.id}
                  onChange={(e) => {
                    const nextAcc = accounts.find((a) => a.id === e.target.value);
                    if (!nextAcc) return;
                    const nextPlacement = defaultPlacementForPlatform(nextAcc.platform);
                    patchTarget(target.key, {
                      accountId: nextAcc.id,
                      placement: nextPlacement,
                      publishMode:
                        target.publishMode === "api" &&
                        nextAcc.apiStatus === "admitted" &&
                        nextPlacement !== "story"
                          ? "api"
                          : "manual",
                    });
                  }}
                >
                  {accounts.map((acc) => (
                    <option key={acc.id} value={acc.id}>
                      {acc.displayName}（{acc.platform}）
                    </option>
                  ))}
                </select>
                <p className="text-xs text-[#506B87]">
                  {account.market} / {account.language} ·{" "}
                  {account.manualEnabled ? "获准发布账号" : "未开通人工发帖"}
                </p>
              </div>

              <div className="grid grid-cols-2 gap-2.5">
                <div className="flex flex-col gap-1">
                  <Label
                    htmlFor={`target-placement-${target.key}`}
                    className="text-xs font-bold text-[#203B57]"
                  >
                    目标版位
                  </Label>
                  <select
                    id={`target-placement-${target.key}`}
                    className="h-9 rounded-md border border-input bg-background px-2 text-xs font-medium text-[#172E4B]"
                    value={target.placement}
                    onChange={(e) => {
                      const nextPlacement = e.target.value as PublishPlacement;
                      patchTarget(target.key, {
                        placement: nextPlacement,
                        publishMode: nextPlacement === "story" ? "manual" : target.publishMode,
                      });
                    }}
                  >
                    {placements.map((pl) => (
                      <option key={pl} value={pl}>
                        {PUBLISH_PLACEMENT_LABELS[pl]}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="flex flex-col gap-1">
                  <Label
                    htmlFor={`target-traffic-${target.key}`}
                    className="text-xs font-bold text-[#203B57]"
                  >
                    流量性质
                  </Label>
                  <select
                    id={`target-traffic-${target.key}`}
                    className="h-9 rounded-md border border-input bg-background px-2 text-xs font-medium text-[#172E4B]"
                    value={target.trafficType}
                    onChange={(e) => patchTarget(target.key, { trafficType: e.target.value as TrafficType })}
                  >
                    <option value="organic">{TRAFFIC_TYPE_LABELS.organic}</option>
                    <option value="paid">{TRAFFIC_TYPE_LABELS.paid}</option>
                  </select>
                </div>
              </div>

              {isStory ? (
                <p className="rounded-md border border-[#CBE0FA] bg-[#EFF6FF] px-2.5 py-2 text-xs text-[#1D406B]">
                  Story 贴纸半自动：确认后自动锁定专属贴纸短链，支持 24 小时到期后凭 Story ID
                  与归档核验说明登记回执。
                </p>
              ) : null}

              {derivedUrl ? (
                <div className="rounded-md bg-[#F2F7FF] px-2.5 py-1.5 text-[11px] text-[#0F3D7A]">
                  <span className="font-medium">本目标渠道短链：</span>
                  <code className="ml-1 font-mono break-all">{derivedUrl}</code>
                </div>
              ) : null}

              <fieldset className="flex min-w-0 flex-col gap-2">
                <legend className="text-xs font-bold text-[#203B57]">发布时间（{ACCOUNT_TIME_ZONE}）</legend>
                <div className="flex gap-2">
                  {(["now", "at"] as const).map((type) => {
                    const selected = target.scheduleType === type;
                    return (
                      <button
                        key={type}
                        type="button"
                        aria-pressed={selected}
                        onClick={() =>
                          patchTarget(target.key, {
                            scheduleType: type,
                            ambiguity: null,
                          })
                        }
                        className={`h-8 w-20 rounded-md border text-xs font-bold transition-colors ${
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

                {target.scheduleType === "now" ? (
                  <p className="text-xs text-[#506B87]">
                    {target.publishMode === "manual"
                      ? isStory
                        ? "确认后进入待人工贴纸发布。"
                        : "确认后进入待人工发布。"
                      : "确认后到时间自动执行。"}
                  </p>
                ) : (
                  <div className="flex flex-col gap-2">
                    <div className="grid grid-cols-[1fr_112px] gap-2">
                      <Input
                        ref={index === 0 ? firstDateInputRef : undefined}
                        type="date"
                        aria-label="定时的当地日期"
                        value={target.localDate}
                        onChange={(e) =>
                          patchTarget(target.key, {
                            localDate: e.target.value,
                            ambiguity: null,
                          })
                        }
                        className="font-medium text-[#23476C]"
                        aria-invalid={timeProblem}
                      />
                      <Input
                        type="time"
                        aria-label="定时的当地时间"
                        value={target.localTime}
                        onChange={(e) =>
                          patchTarget(target.key, {
                            localTime: e.target.value,
                            ambiguity: null,
                          })
                        }
                        className="font-medium text-[#23476C]"
                        aria-invalid={timeProblem}
                      />
                    </div>

                    {chosenInstant ? (
                      <p className="text-xs text-[#506B87]">
                        换算为 UTC：{formatUtcTime(chosenInstant)} UTC（{formatZoneOffset(chosenInstant)}）
                      </p>
                    ) : resolution.kind !== "ambiguous" ? (
                      <p className="text-xs text-[#506B87]">
                        请选择账号所在地（{ACCOUNT_TIME_ZONE}）未来的日期与时间。
                      </p>
                    ) : null}

                    {resolution.kind === "ambiguous" ? (
                      <RadioGroup
                        value={target.ambiguity ?? ""}
                        onValueChange={(value) =>
                          patchTarget(target.key, { ambiguity: value as "earlier" | "later" })
                        }
                        className="gap-1.5 rounded-lg border border-[#DBE7F8] bg-[#F1F7FF] p-3"
                        aria-label="这个当地时间出现两次，选择按哪一个发布"
                      >
                        <p className="text-xs font-medium text-foreground">
                          该时间因夏令时切换会出现两次，请选择按哪一次执行：
                        </p>
                        {(["earlier", "later"] as const).map((which) => {
                          const instant = which === "earlier" ? resolution.earlier : resolution.later;
                          if (!instant) return null;
                          return (
                            <Label key={which} className="font-normal text-xs">
                              <RadioGroupItem value={which} />
                              <span>
                                {which === "earlier" ? "较早的一次" : "较晚的一次"}（{formatUtcTime(instant)}{" "}
                                UTC / {formatZoneOffset(instant)}）
                              </span>
                            </Label>
                          );
                        })}
                      </RadioGroup>
                    ) : null}

                    {timeProblem ? (
                      <p
                        role="alert"
                        className="rounded-md border border-[#F0C9BC] bg-[#FFF0EC] px-2.5 py-2 text-xs text-[#9A3927]"
                      >
                        请选择未来的有效日期与时间；若遇到夏令时重复时刻请明确勾选偏移。
                      </p>
                    ) : null}
                  </div>
                )}
              </fieldset>

              <fieldset className="flex flex-col gap-1.5">
                <legend className="text-xs font-bold text-[#203B57]">发布方式</legend>
                <RadioGroup
                  value={target.publishMode}
                  onValueChange={(value) =>
                    patchTarget(target.key, { publishMode: value as "manual" | "api" })
                  }
                  className="gap-1.5"
                  aria-label="发布方式"
                >
                  <Label className="font-normal text-xs text-[#223E5D]">
                    <RadioGroupItem value="manual" disabled={!account.manualEnabled} />
                    {isStory ? "人工贴纸半自动发布" : "人工发帖"}
                  </Label>
                  <Label className="font-normal text-xs text-[#223E5D]">
                    <RadioGroupItem value="api" disabled={!apiAdmitted} />
                    自动发帖（API）
                  </Label>
                </RadioGroup>
                <p className="text-[11px] text-[#506B87]">
                  {isStory
                    ? "Instagram Story Link Sticker 仅支持人工贴纸半自动发布。"
                    : apiAdmitted
                      ? "官方 API 已准入，可人工或自动发帖。"
                      : "API 待准入，当前可用人工发帖。"}
                </p>
              </fieldset>
            </div>
          );
        })}

        {nextPair ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={addTarget}
            className="w-full border-dashed border-[#9DBCE3] text-[#1157A3]"
          >
            + 添加发布目标平台 / 版位（如 {nextPair.account.displayName} ·{" "}
            {PUBLISH_PLACEMENT_LABELS[nextPair.placement]}）
          </Button>
        ) : null}
      </div>
    </Panel>
  );
}
