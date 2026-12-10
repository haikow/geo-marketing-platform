"use client";

// V4.11.6 发布任务页独立筛选工具栏（PRD 3.5 & 6.1 P0-AC-10；交互原型 275-624 / 411-30）：
// 支持“全部日期 / 自定义日期（起止年 / 月 / 日，允许未来计划日期）”、任务状态、发布平台与一键重置。

import type { PromotionPlatformView } from "@geo-platform/core";
import { isValidYmd, TASK_STATUS_LABELS, type TaskStatus, taskStatuses } from "@geo-platform/shared";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { AppDialog } from "@/components/app/app-dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

interface TasksFilterBarProps {
  today: string;
  defaultEnd: string;
  startDate: string | null;
  endDate: string | null;
  status: TaskStatus | null;
  platform: string | null;
  platforms: PromotionPlatformView[];
  totalCount: number;
}

export function TasksFilterBar({
  today,
  defaultEnd,
  startDate,
  endDate,
  status,
  platform,
  platforms,
  totalCount,
}: TasksFilterBarProps) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [dateMode, setDateMode] = useState<"all" | "custom">(startDate || endDate ? "custom" : "all");
  const [startInput, setStartInput] = useState(startDate ?? today);
  const [endInput, setEndInput] = useState(endDate ?? defaultEnd);
  const [statusInput, setStatusInput] = useState<string>(status ?? "all");
  const [platformInput, setPlatformInput] = useState<string>(platform ?? "all");
  const [error, setError] = useState<string | null>(null);

  const hasFilters = Boolean(startDate || endDate || status || platform);
  const platformLabel = platform
    ? (platforms.find((p) => p.sourceCode === platform)?.displayName ?? platform)
    : "全部平台";
  const statusLabel = status ? TASK_STATUS_LABELS[status] : "全部状态";
  const rangeLabel = startDate && endDate ? `${startDate} — ${endDate}` : "全部日期";

  function apply() {
    setError(null);
    const next = new URLSearchParams();
    if (dateMode === "custom") {
      if (!isValidYmd(startInput) || !isValidYmd(endInput)) {
        setError("请选择完整、有效的开始日期和结束日期");
        return;
      }
      if (startInput > endInput) {
        setError("开始日期不能晚于结束日期");
        return;
      }
      next.set("startDate", startInput);
      next.set("endDate", endInput);
    }
    if (statusInput !== "all") next.set("status", statusInput);
    if (platformInput !== "all") next.set("platform", platformInput);
    const qs = next.toString();
    setOpen(false);
    // 切换地址本身会重新请求服务端数据，不再紧跟 router.refresh()
    router.push(qs ? `/tasks?${qs}` : "/tasks");
  }

  function resetAll() {
    setDateMode("all");
    setStartInput(today);
    setEndInput(defaultEnd);
    setStatusInput("all");
    setPlatformInput("all");
    setError(null);
    setOpen(false);
    router.push("/tasks");
  }

  return (
    <div className="flex flex-col gap-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <Button
            variant={startDate || endDate ? "default" : "outline"}
            size="sm"
            onClick={() => {
              setDateMode(startDate || endDate ? "custom" : "all");
              setOpen(true);
            }}
          >
            {startDate && endDate ? `自定义日期：${rangeLabel}` : "自定义日期"}
          </Button>
          <Button variant={status ? "default" : "outline"} size="sm" onClick={() => setOpen(true)}>
            状态：{statusLabel}
          </Button>
          <Button variant={platform ? "default" : "outline"} size="sm" onClick={() => setOpen(true)}>
            平台：{platformLabel}
          </Button>
          {hasFilters ? (
            <Button variant="outline" size="sm" onClick={resetAll}>
              重置筛选
            </Button>
          ) : null}
        </div>
        <span className="text-xs text-muted-foreground">
          {rangeLabel} · 上海自然日 · 本页 {totalCount} 条（已发布按实际发布时间，未发布按计划时间）
        </span>
      </div>

      {open ? (
        <AppDialog
          open
          onOpenChange={setOpen}
          size="md"
          title="渠道与发布 · 自定义日期与筛选"
          description="已发布任务按有效回执实际发布时间筛选，未发布任务按计划发布时间筛选，支持查询未来计划日期。"
          footerLeft={
            <Button variant="outline" onClick={resetAll}>
              重置筛选
            </Button>
          }
          footer={
            <>
              <Button variant="outline" onClick={() => setOpen(false)}>
                取消
              </Button>
              <Button onClick={apply}>应用筛选</Button>
            </>
          }
        >
          <div className="flex flex-col gap-3">
            <div className="flex flex-col gap-1.5">
              <Label>日期范围</Label>
              <div className="flex gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant={dateMode === "all" ? "default" : "outline"}
                  onClick={() => setDateMode("all")}
                >
                  全部日期
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant={dateMode === "custom" ? "default" : "outline"}
                  onClick={() => setDateMode("custom")}
                >
                  自定义日期
                </Button>
              </div>
            </div>

            {dateMode === "custom" ? (
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="flex flex-col gap-1">
                  <Label htmlFor="tasks-start-date">开始日期（年 / 月 / 日）</Label>
                  <Input
                    id="tasks-start-date"
                    type="date"
                    value={startInput}
                    onChange={(e) => setStartInput(e.target.value)}
                  />
                </div>
                <div className="flex flex-col gap-1">
                  <Label htmlFor="tasks-end-date">结束日期（年 / 月 / 日，允许未来排期）</Label>
                  <Input
                    id="tasks-end-date"
                    type="date"
                    value={endInput}
                    onChange={(e) => setEndInput(e.target.value)}
                  />
                </div>
              </div>
            ) : null}

            <div className="grid gap-3 sm:grid-cols-2">
              <div className="flex flex-col gap-1">
                <Label htmlFor="tasks-status-select">任务状态</Label>
                <select
                  id="tasks-status-select"
                  className="h-9 rounded-md border border-input bg-background px-2.5 text-sm"
                  value={statusInput}
                  onChange={(e) => setStatusInput(e.target.value)}
                >
                  <option value="all">全部状态</option>
                  {taskStatuses.map((st) => (
                    <option key={st} value={st}>
                      {TASK_STATUS_LABELS[st]}
                    </option>
                  ))}
                </select>
              </div>

              <div className="flex flex-col gap-1">
                <Label htmlFor="tasks-platform-select">发布平台</Label>
                <select
                  id="tasks-platform-select"
                  className="h-9 rounded-md border border-input bg-background px-2.5 text-sm"
                  value={platformInput}
                  onChange={(e) => setPlatformInput(e.target.value)}
                >
                  <option value="all">全部平台</option>
                  {platforms.map((p) => (
                    <option key={p.sourceCode} value={p.sourceCode}>
                      {p.displayName}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {error ? (
              <p role="alert" className="text-sm text-[#A42C25]">
                {error}
              </p>
            ) : null}
          </div>
        </AppDialog>
      ) : null}
    </div>
  );
}
