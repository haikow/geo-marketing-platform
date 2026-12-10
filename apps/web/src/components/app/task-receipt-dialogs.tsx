"use client";

// 登记对账结论与更正发布回执（PRD 3.5.3 / 3.5.4；交互原型 04.01 / 04.04）。
// 校验没过时已填的内容都保留，改一改就能重试；原帖账号不符或链接重复有专门的提示。

import type { PublishTaskView } from "@geo-platform/core";
import { RECEIPT_CORRECTION_LABELS, type ReceiptCorrection, receiptCorrections } from "@geo-platform/shared";
import { type RefObject, useEffect, useRef, useState } from "react";
import { AppDialog } from "@/components/app/app-dialog";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { ApiError, api, errorMessage } from "@/lib/api-client";
import { toDateTimeLocal } from "@/lib/schedule-time";

/** 实际时间按上海时间填写；上海不实行夏令时，同一个当地时间只会出现一次。 */
const SHANGHAI = "Asia/Shanghai";

const RECEIPT_REJECTED_MESSAGE = "原帖账号不符或链接已被其他回执使用。保留填写，复核后再提交。";

/** 日期时间选择框的值（例：2026-12-05T09:00）换成接口要的 UTC 时刻；格式不对返回 null。 */
function shanghaiToIso(value: string): string | null {
  const instant = new Date(`${value}:00+08:00`);
  return Number.isNaN(instant.getTime()) ? null : instant.toISOString();
}

interface ReceiptFieldsProps {
  handle: string;
  isStory: boolean;
  actualAt: string;
  onActualAtChange: (value: string) => void;
  postUrl: string;
  onPostUrlChange: (value: string) => void;
  postId: string;
  onPostIdChange: (value: string) => void;
  checked: boolean;
  onCheckedChange: (value: boolean) => void;
  /** 勾选框旁的确认语 */
  confirmLabel: string;
  urlRef: RefObject<HTMLInputElement | null>;
}

/** 核对账号（只读）、实际时间、原帖链接/Story 归档证据键和核对确认，两个回执弹窗共用。 */
function ReceiptFields({
  handle,
  isStory,
  actualAt,
  onActualAtChange,
  postUrl,
  onPostUrlChange,
  postId,
  onPostIdChange,
  checked,
  onCheckedChange,
  confirmLabel,
  urlRef,
}: ReceiptFieldsProps) {
  return (
    <>
      <div className="grid gap-4 sm:grid-cols-2">
        <div className="flex flex-col gap-1">
          <Label htmlFor="receipt-account">核对账号</Label>
          <Input id="receipt-account" readOnly value={handle} className="bg-[#F5F8FC] text-[#516582]" />
        </div>
        <div className="flex flex-col gap-1">
          <Label htmlFor="receipt-time">实际时间（上海）</Label>
          <Input
            id="receipt-time"
            type="datetime-local"
            value={actualAt}
            onChange={(event) => onActualAtChange(event.target.value)}
          />
        </div>
      </div>
      <div className="flex flex-col gap-1">
        <Label htmlFor="receipt-url">
          {isStory ? "Story 公开链接（24 小时到期已归档可留空）" : "原帖 URL"}
        </Label>
        <Input
          ref={urlRef}
          id="receipt-url"
          type="url"
          value={postUrl}
          onChange={(event) => onPostUrlChange(event.target.value)}
          placeholder={
            isStory
              ? "https://www.instagram.com/stories/...（若已超过 24h 到期可留空）"
              : "https://www.instagram.com/p/…"
          }
        />
      </div>
      <div className="flex flex-col gap-1">
        <Label htmlFor="receipt-post-id">
          {isStory ? "Story ID / 唯一归档证据键（无公开链接时必填）" : "平台帖子 ID（可选）"}
        </Label>
        <Input
          id="receipt-post-id"
          value={postId}
          maxLength={200}
          onChange={(event) => onPostIdChange(event.target.value)}
          placeholder={isStory ? "例如：IG-STORY-ARCHIVE-20260410-01" : "选填：平台原生帖子编号"}
        />
      </div>
      <Label htmlFor="receipt-checked" className="font-normal">
        <Checkbox
          id="receipt-checked"
          checked={checked}
          onCheckedChange={(value) => onCheckedChange(value === true)}
        />
        {confirmLabel}
      </Label>
    </>
  );
}

function ReadOnlyAccount({ handle }: { handle: string }) {
  return (
    <div className="grid gap-4 sm:grid-cols-2">
      <div className="flex flex-col gap-1">
        <Label htmlFor="receipt-account">核对账号</Label>
        <Input id="receipt-account" readOnly value={handle} className="bg-[#F5F8FC] text-[#516582]" />
      </div>
    </div>
  );
}

/**
 * 没通过时的提示：一句话加一个把视线带回表单的按钮。
 * 服务端拒绝（账号不符、链接重复）用红底提示条；表单本身没填好只在下方用红字说明。
 */
function RejectionBox({
  message,
  variant,
  actionLabel,
  onAction,
}: {
  message: string;
  variant: "boxed" | "plain";
  actionLabel: string;
  onAction: () => void;
}) {
  return (
    <div
      role="alert"
      className={
        variant === "boxed"
          ? "flex flex-wrap items-center justify-between gap-3 rounded-md border border-[#F2C4BB] bg-[#FFF0ED] px-4 py-3"
          : "flex flex-wrap items-center justify-between gap-3"
      }
    >
      <p className={variant === "boxed" ? "text-[#A72E22]" : "text-xs font-medium text-[#BF2930]"}>
        {message}
      </p>
      <Button onClick={onAction}>{actionLabel}</Button>
    </div>
  );
}

const OUTCOMES = [
  { value: "published", label: "已在原生平台发布" },
  { value: "not_published", label: "确认未发布，恢复办理" },
  { value: "unknown", label: "仍无法确认" },
] as const;

type Outcome = (typeof OUTCOMES)[number]["value"];

/** 勾选框旁的确认语：没有原帖可核对时，不能还写着“已核对原帖”。 */
const CONFIRM_LABELS: Record<Outcome, string> = {
  published: "我在平台已核对原帖、账号与实际时间",
  not_published: "我已在平台账号后台核对，确认这条内容没有发出",
  unknown: "我已在平台账号后台核对过，仍无法确认结果",
};

interface DialogProps {
  /** 任务由页面直接传进来（不是接口返回的 JSON），时间是 Date */
  task: PublishTaskView;
  /** 保存成功或关掉弹窗后由页面重新读取任务 */
  onDone: () => void;
}

/**
 * 登记对账结论：结果未知的三条分支（交互原型设计说明 04.02）——
 * 找到有效原帖就登记唯一有效回执；确认未发要留下证据，任务回到待发布；仍无法确认则保持待对账。
 */
export function ReconcileDialog({ task, onDone }: DialogProps) {
  const isStory = task.placement === "story" || task.storySemiAuto;
  const [outcome, setOutcome] = useState<Outcome>("published");
  const [actualAt, setActualAt] = useState("");
  const [postUrl, setPostUrl] = useState("");
  const [postId, setPostId] = useState("");
  const [checked, setChecked] = useState(false);
  const [reason, setReason] = useState("");
  const [rejected, setRejected] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const urlRef = useRef<HTMLInputElement>(null);
  const reasonRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    urlRef.current?.focus();
  }, []);

  async function submit() {
    if (pending) return;
    setError(null);
    setRejected(false);
    // 这里只查最常见的问题；账号是否相符、链接或证据键是否重复由服务端核对。
    if (!checked) {
      setError("请先在平台上核对，再勾选确认");
      return;
    }
    let body: Record<string, unknown>;
    if (outcome === "published") {
      if (!postUrl.trim() && !isStory) {
        setError("请填写原帖 URL");
        return;
      }
      if (!postUrl.trim() && isStory && (!postId.trim() || !reason.trim())) {
        setError("Story 已过期无公开链接时，请填写 Story ID / 归档证据键并在下方补充核对说明");
        return;
      }
      const iso = actualAt ? shanghaiToIso(actualAt) : null;
      if (!iso) {
        setError("请选择实际发布时间");
        return;
      }
      body = {
        action: "record_receipt",
        postUrl: postUrl.trim(),
        ...(postId.trim() ? { postId: postId.trim() } : {}),
        actualAt: iso,
        reason: reason.trim(),
      };
    } else {
      if (!reason.trim()) {
        setError(outcome === "not_published" ? "请说明核对的经过或原因" : "请说明目前的情况");
        return;
      }
      body = {
        action: outcome === "not_published" ? "not_published" : "still_unknown",
        reason: reason.trim(),
      };
    }
    setPending(true);
    try {
      await api(`/api/v1/tasks/${task.id}/actions`, { method: "POST", body: JSON.stringify(body) });
      onDone();
    } catch (cause) {
      if (cause instanceof ApiError && cause.code === "CONFLICT") setRejected(true);
      else setError(errorMessage(cause));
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
      title="登记对账结论"
      footerLeft={
        <Button variant="outline" onClick={onDone} disabled={pending}>
          取消
        </Button>
      }
      footer={
        <Button onClick={submit} disabled={pending}>
          {pending ? "保存中…" : "保存对账结论"}
        </Button>
      }
    >
      <div className="flex flex-col gap-1">
        <Label htmlFor="reconcile-outcome">实际结果</Label>
        <Select
          id="reconcile-outcome"
          value={outcome}
          onChange={(event) => setOutcome(event.target.value as Outcome)}
        >
          {OUTCOMES.map((item) => (
            <option key={item.value} value={item.value}>
              {item.label}
            </option>
          ))}
        </Select>
      </div>
      {outcome === "published" ? (
        <ReceiptFields
          handle={task.account.handle}
          isStory={isStory}
          actualAt={actualAt}
          onActualAtChange={setActualAt}
          postUrl={postUrl}
          onPostUrlChange={setPostUrl}
          postId={postId}
          onPostIdChange={setPostId}
          checked={checked}
          onCheckedChange={setChecked}
          confirmLabel={
            isStory
              ? "我在 Instagram 已核对 Story 贴纸 / 归档记录、账号与实际发布时间"
              : CONFIRM_LABELS.published
          }
          urlRef={urlRef}
        />
      ) : (
        <>
          <ReadOnlyAccount handle={task.account.handle} />
          <Label htmlFor="receipt-checked" className="font-normal">
            <Checkbox
              id="receipt-checked"
              checked={checked}
              onCheckedChange={(value) => setChecked(value === true)}
            />
            {CONFIRM_LABELS[outcome]}
          </Label>
        </>
      )}
      <div className="flex flex-col gap-1">
        <Label htmlFor="reconcile-reason">核对证据或原因</Label>
        <Textarea
          ref={reasonRef}
          id="reconcile-reason"
          rows={3}
          maxLength={300}
          value={reason}
          onChange={(event) => setReason(event.target.value)}
        />
      </div>
      {rejected ? (
        <RejectionBox
          message={RECEIPT_REJECTED_MESSAGE}
          variant="boxed"
          actionLabel="返回修正"
          onAction={() => {
            setRejected(false);
            urlRef.current?.focus();
          }}
        />
      ) : null}
      {error ? (
        <p role="alert" className="text-[#A42C25]">
          {error}
        </p>
      ) : null}
    </AppDialog>
  );
}

/** 更正发布回执：实际已发只改链接或时间，任务仍是成功；误记成功则撤销并转回待对账。 */
export function CorrectReceiptDialog({ task, onDone }: DialogProps) {
  const receipt = task.receipt;
  const isStory = task.placement === "story" || task.storySemiAuto;
  const [kind, setKind] = useState<ReceiptCorrection>("link_or_time");
  const [actualAt, setActualAt] = useState(() =>
    receipt ? toDateTimeLocal(new Date(receipt.actualAt), SHANGHAI) : "",
  );
  const [postUrl, setPostUrl] = useState(receipt?.postUrl ?? "");
  const [postId, setPostId] = useState(receipt?.postId ?? "");
  const [checked, setChecked] = useState(false);
  const [reason, setReason] = useState("");
  const [rejected, setRejected] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const urlRef = useRef<HTMLInputElement>(null);
  const reasonRef = useRef<HTMLTextAreaElement>(null);

  async function submit() {
    if (pending) return;
    setError(null);
    setRejected(false);
    if (!reason.trim()) {
      setError("请填写更正原因。原回执仍有效。");
      reasonRef.current?.focus();
      return;
    }
    let body: Record<string, unknown>;
    if (kind === "link_or_time") {
      if (!checked) {
        setError("请先在平台上核对，再勾选确认");
        return;
      }
      if (!postUrl.trim() && !isStory) {
        setError("请填写原帖 URL");
        return;
      }
      if (!postUrl.trim() && isStory && !postId.trim()) {
        setError("Story 无公开链接时请填写唯一 Story ID / 归档证据键");
        return;
      }
      const iso = actualAt ? shanghaiToIso(actualAt) : null;
      if (!iso) {
        setError("请选择实际发布时间");
        return;
      }
      body = {
        kind,
        postUrl: postUrl.trim(),
        ...(postId.trim() ? { postId: postId.trim() } : {}),
        actualAt: iso,
        reason: reason.trim(),
      };
    } else {
      body = { kind, reason: reason.trim() };
    }
    setPending(true);
    try {
      await api(`/api/v1/tasks/${task.id}/receipt/correction`, {
        method: "POST",
        body: JSON.stringify(body),
      });
      onDone();
    } catch (cause) {
      if (cause instanceof ApiError && cause.code === "CONFLICT") setRejected(true);
      else
        setError(
          cause instanceof ApiError && cause.code === "VALIDATION"
            ? `${cause.message}。原回执仍有效。`
            : errorMessage(cause),
        );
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
      title="更正发布回执"
      footerLeft={
        <Button variant="outline" onClick={onDone} disabled={pending}>
          取消
        </Button>
      }
      footer={
        <Button onClick={submit} disabled={pending}>
          {pending ? "保存中…" : "保存更正"}
        </Button>
      }
    >
      <div className="flex flex-col gap-1">
        <Label htmlFor="correction-kind">更正类型</Label>
        <Select
          id="correction-kind"
          value={kind}
          onChange={(event) => setKind(event.target.value as ReceiptCorrection)}
        >
          {receiptCorrections.map((value) => (
            <option key={value} value={value}>
              {RECEIPT_CORRECTION_LABELS[value]}
            </option>
          ))}
        </Select>
      </div>
      {kind === "link_or_time" ? (
        <ReceiptFields
          handle={task.account.handle}
          isStory={isStory}
          actualAt={actualAt}
          onActualAtChange={setActualAt}
          postUrl={postUrl}
          onPostUrlChange={setPostUrl}
          postId={postId}
          onPostIdChange={setPostId}
          checked={checked}
          onCheckedChange={setChecked}
          confirmLabel={
            isStory
              ? "我在 Instagram 已核对 Story 贴纸 / 归档记录、账号与实际发布时间"
              : CONFIRM_LABELS.published
          }
          urlRef={urlRef}
        />
      ) : (
        <ReadOnlyAccount handle={task.account.handle} />
      )}
      <div className="flex flex-col gap-1">
        <Label htmlFor="correction-reason">更正原因</Label>
        <Textarea
          ref={reasonRef}
          id="correction-reason"
          rows={3}
          maxLength={300}
          value={reason}
          onChange={(event) => setReason(event.target.value)}
        />
      </div>
      {rejected ? (
        <RejectionBox
          message={RECEIPT_REJECTED_MESSAGE}
          variant="boxed"
          actionLabel="返回修正"
          onAction={() => {
            setRejected(false);
            urlRef.current?.focus();
          }}
        />
      ) : null}
      {error ? (
        <RejectionBox
          message={error}
          variant="plain"
          actionLabel="返回修改"
          onAction={() => {
            setError(null);
            reasonRef.current?.focus();
          }}
        />
      ) : null}
    </AppDialog>
  );
}
