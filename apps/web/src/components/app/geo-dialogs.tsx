"use client";

// GEO 监测优化里的表单弹窗（PRD 3.6；交互原型 05）：登记基线、同口径复查、待复测安排、优化与执行证据。
// 规则都在 core：这里只收集输入，把服务端打回来的原因原样显示给员工。

import type { EvidenceView, GeoSampleView, SeoEvidenceView } from "@geo-platform/core";
import {
  GEO_MARK_LABELS,
  GEO_SAMPLE_STATUS_LABELS,
  geoMarks,
  geoSampleStatuses,
  SEO_EVIDENCE_KIND_LABELS,
  seoEvidenceKinds,
} from "@geo-platform/shared";
import { type ReactNode, useState } from "react";
import { AppDialog } from "@/components/app/app-dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { api, errorMessage } from "@/lib/api-client";
import { useRequestKey } from "@/lib/request-key";

interface FormProps {
  title: string;
  /** 保存按钮的文字：保存基线 / 保存复查 / 标记待复测 / 保存执行证据 */
  submitLabel: string;
  pending: boolean;
  error: string | null;
  onClose: () => void;
  onSubmit: () => void;
  children: ReactNode;
}

function FormDialog({ title, submitLabel, pending, error, onClose, onSubmit, children }: FormProps) {
  return (
    <AppDialog
      open
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
      title={title}
      className="sm:max-w-[680px]"
      footerLeft={
        <Button variant="outline" onClick={onClose} disabled={pending}>
          取消
        </Button>
      }
      footer={
        <Button onClick={onSubmit} disabled={pending}>
          {pending ? "正在保存…" : submitLabel}
        </Button>
      }
    >
      <p className="text-[#182D4B]">美国 · en-US · 使用实际录得的证据</p>
      {children}
      {error ? (
        <p role="alert" className="text-[#BF2930]">
          {error}
        </p>
      ) : null}
    </AppDialog>
  );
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

/** 输入框里的“2026-12-02T11:00”拆成接口要的日期与时间。 */
function splitObserved(value: string): { localDate: string; localTime: string } {
  const [localDate = "", localTime = ""] = value.split("T");
  return { localDate, localTime };
}

/** 现在的上海时间，给“观察时间”一个默认值；员工应该改成实际观察的那一刻。 */
function shanghaiNow(): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(new Date());
  const get = (type: string) => parts.find((part) => part.type === type)?.value ?? "";
  return `${get("year")}-${get("month")}-${get("day")}T${get("hour")}:${get("minute")}`;
}

interface SaveProps {
  onClose: () => void;
  /** 保存成功后带着最新的证据回去：页面据此打开详情 */
  onSaved: (view: EvidenceView) => void;
}

export function GeoBaselineDialog({
  /** 传了基线就是“同口径复查”：问题和基线条件带过来，其余重新填 */
  baseline,
  ...rest
}: SaveProps & { baseline?: { sample: GeoSampleView; question: string } }) {
  const requestKey = useRequestKey();
  const recheck = baseline !== undefined;
  const [question, setQuestion] = useState(baseline?.question ?? "");
  const [conditions, setConditions] = useState(baseline?.sample.conditions ?? "");
  const [entry, setEntry] = useState(baseline?.sample.entry ?? "");
  const [entryVersion, setEntryVersion] = useState(baseline?.sample.entryVersion ?? "");
  const [observedAt, setObservedAt] = useState(shanghaiNow);
  const [evidenceUrl, setEvidenceUrl] = useState("");
  const [answerText, setAnswerText] = useState("");
  const [status, setStatus] = useState<string>("valid");
  const [mentioned, setMentioned] = useState<string>("no");
  const [citation, setCitation] = useState("");
  const [suggestion, setSuggestion] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit() {
    if (pending) return;
    const sample = {
      conditions: conditions.trim(),
      entry: entry.trim(),
      entryVersion: entryVersion.trim(),
      observedAt: splitObserved(observedAt),
      ...(evidenceUrl.trim() ? { evidenceUrl: evidenceUrl.trim() } : {}),
      answerText: answerText.trim(),
      status,
      // 没有有效回答时不判断提及，交给服务端记为“不确定”。
      mentioned: status === "valid" ? mentioned : "unknown",
      citations: citation.trim() ? [citation.trim()] : [],
    };
    const input = recheck
      ? { baselineId: baseline.sample.id, ...sample }
      : { question: question.trim(), ...sample, suggestion: suggestion.trim() };
    setPending(true);
    setError(null);
    try {
      const view = await api<EvidenceView>(recheck ? "/api/v1/geo/rechecks" : "/api/v1/geo/baselines", {
        method: "POST",
        body: JSON.stringify({ requestId: requestKey(input), ...input }),
      });
      rest.onSaved(view);
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      setPending(false);
    }
  }

  return (
    <FormDialog
      title={recheck ? "同口径复查" : "登记 GEO 回答基线"}
      submitLabel={recheck ? "保存复查" : "保存基线"}
      pending={pending}
      error={error}
      onClose={rest.onClose}
      onSubmit={submit}
    >
      <Field label="非品牌问题" htmlFor="geo-question">
        <Input
          id="geo-question"
          value={question}
          maxLength={300}
          disabled={recheck}
          onChange={(event) => setQuestion(event.target.value)}
        />
      </Field>
      <Field label="采样条件（设备、地区等）" htmlFor="geo-conditions">
        <Input
          id="geo-conditions"
          value={conditions}
          maxLength={200}
          onChange={(event) => setConditions(event.target.value)}
        />
      </Field>
      <Field label="联网 AI 入口" htmlFor="geo-entry">
        <Input
          id="geo-entry"
          value={entry}
          maxLength={100}
          onChange={(event) => setEntry(event.target.value)}
        />
      </Field>
      <Field label="模型或入口版本" htmlFor="geo-entry-version">
        <Input
          id="geo-entry-version"
          value={entryVersion}
          maxLength={100}
          onChange={(event) => setEntryVersion(event.target.value)}
        />
      </Field>
      <Field label="观察时间（上海）" htmlFor="geo-observed">
        <Input
          id="geo-observed"
          type="datetime-local"
          value={observedAt}
          onChange={(event) => setObservedAt(event.target.value)}
        />
      </Field>
      <Field label="原始证据 URL（可选）" htmlFor="geo-evidence-url">
        <Input
          id="geo-evidence-url"
          type="url"
          value={evidenceUrl}
          maxLength={500}
          onChange={(event) => setEvidenceUrl(event.target.value)}
        />
      </Field>
      <Field label="原始回答或失败记录" htmlFor="geo-answer">
        <Textarea
          id="geo-answer"
          rows={4}
          value={answerText}
          maxLength={5000}
          onChange={(event) => setAnswerText(event.target.value)}
        />
      </Field>
      <Field label="样本结果" htmlFor="geo-status">
        <Select id="geo-status" value={status} onChange={(event) => setStatus(event.target.value)}>
          {geoSampleStatuses.map((value) => (
            <option key={value} value={value}>
              {GEO_SAMPLE_STATUS_LABELS[value]}
            </option>
          ))}
        </Select>
      </Field>
      <Field label="品牌 / 产品提及" htmlFor="geo-mentioned">
        <Select
          id="geo-mentioned"
          value={status === "valid" ? mentioned : "unknown"}
          disabled={status !== "valid"}
          onChange={(event) => setMentioned(event.target.value)}
        >
          {geoMarks.map((value) => (
            <option key={value} value={value}>
              {GEO_MARK_LABELS[value]}
            </option>
          ))}
        </Select>
      </Field>
      <Field label="实际引用链接" htmlFor="geo-citation">
        <Input
          id="geo-citation"
          type="url"
          value={citation}
          maxLength={500}
          onChange={(event) => setCitation(event.target.value)}
        />
      </Field>
      {recheck ? null : (
        <Field label="优化建议" htmlFor="geo-suggestion">
          <Textarea
            id="geo-suggestion"
            rows={2}
            value={suggestion}
            maxLength={1000}
            onChange={(event) => setSuggestion(event.target.value)}
          />
        </Field>
      )}
    </FormDialog>
  );
}

export function SeoBaselineDialog({ ...rest }: SaveProps) {
  const requestKey = useRequestKey();
  const [query, setQuery] = useState("");
  const [siteUrl, setSiteUrl] = useState("");
  const [source, setSource] = useState("");
  const [kind, setKind] = useState<string>("manual_observation");
  const [observedAt, setObservedAt] = useState(shanghaiNow);
  const [evidenceUrl, setEvidenceUrl] = useState("");
  const [evidenceText, setEvidenceText] = useState("");
  const [observation, setObservation] = useState("");
  const [suggestion, setSuggestion] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit() {
    if (pending) return;
    const input = {
      query: query.trim(),
      siteUrl: siteUrl.trim(),
      source: source.trim(),
      kind,
      observedAt: splitObserved(observedAt),
      ...(evidenceUrl.trim() ? { evidenceUrl: evidenceUrl.trim() } : {}),
      evidenceText: evidenceText.trim(),
      observation: observation.trim(),
      suggestion: suggestion.trim(),
    };
    setPending(true);
    setError(null);
    try {
      const view = await api<EvidenceView>("/api/v1/geo/seo-baselines", {
        method: "POST",
        body: JSON.stringify({ requestId: requestKey(input), ...input }),
      });
      rest.onSaved(view);
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      setPending(false);
    }
  }

  return (
    <FormDialog
      title="登记 SEO 搜索基线"
      submitLabel="保存基线"
      pending={pending}
      error={error}
      onClose={rest.onClose}
      onSubmit={submit}
    >
      <Field label="重点查询" htmlFor="seo-query">
        <Input
          id="seo-query"
          value={query}
          maxLength={200}
          onChange={(event) => setQuery(event.target.value)}
        />
      </Field>
      <Field label="目标官网 URL" htmlFor="seo-site">
        <Input
          id="seo-site"
          type="url"
          value={siteUrl}
          maxLength={500}
          onChange={(event) => setSiteUrl(event.target.value)}
        />
      </Field>
      <Field label="来源 / 搜索入口" htmlFor="seo-source">
        <Input
          id="seo-source"
          value={source}
          maxLength={100}
          onChange={(event) => setSource(event.target.value)}
        />
      </Field>
      <Field label="证据类型（搜索或页面）" htmlFor="seo-kind">
        <Select id="seo-kind" value={kind} onChange={(event) => setKind(event.target.value)}>
          {seoEvidenceKinds.map((value) => (
            <option key={value} value={value}>
              {SEO_EVIDENCE_KIND_LABELS[value]}
            </option>
          ))}
        </Select>
      </Field>
      <Field label="观察时间（上海）" htmlFor="seo-observed">
        <Input
          id="seo-observed"
          type="datetime-local"
          value={observedAt}
          onChange={(event) => setObservedAt(event.target.value)}
        />
      </Field>
      <Field label="原始证据 URL（可选）" htmlFor="seo-evidence-url">
        <Input
          id="seo-evidence-url"
          type="url"
          value={evidenceUrl}
          maxLength={500}
          onChange={(event) => setEvidenceUrl(event.target.value)}
        />
      </Field>
      <Field label="实际搜索或页面证据" htmlFor="seo-evidence-text">
        <Textarea
          id="seo-evidence-text"
          rows={3}
          value={evidenceText}
          maxLength={2000}
          onChange={(event) => setEvidenceText(event.target.value)}
        />
      </Field>
      <Field label="人工观察结果（位置或页面状态）" htmlFor="seo-observation">
        <Textarea
          id="seo-observation"
          rows={2}
          value={observation}
          maxLength={1000}
          onChange={(event) => setObservation(event.target.value)}
        />
      </Field>
      <Field label="优化建议" htmlFor="seo-suggestion">
        <Textarea
          id="seo-suggestion"
          rows={2}
          value={suggestion}
          maxLength={1000}
          onChange={(event) => setSuggestion(event.target.value)}
        />
      </Field>
    </FormDialog>
  );
}

export function SeoRecheckDialog({ baseline, ...rest }: SaveProps & { baseline: SeoEvidenceView }) {
  const requestKey = useRequestKey();
  const [observedAt, setObservedAt] = useState(shanghaiNow);
  const [evidenceUrl, setEvidenceUrl] = useState("");
  const [evidenceText, setEvidenceText] = useState("");
  const [observation, setObservation] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit() {
    if (pending) return;
    const input = {
      baselineId: baseline.id,
      observedAt: splitObserved(observedAt),
      ...(evidenceUrl.trim() ? { evidenceUrl: evidenceUrl.trim() } : {}),
      evidenceText: evidenceText.trim(),
      observation: observation.trim(),
    };
    setPending(true);
    setError(null);
    try {
      const view = await api<EvidenceView>("/api/v1/geo/seo-rechecks", {
        method: "POST",
        body: JSON.stringify({ requestId: requestKey(input), ...input }),
      });
      rest.onSaved(view);
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      setPending(false);
    }
  }

  return (
    <FormDialog
      title="同口径复查"
      submitLabel="保存复查"
      pending={pending}
      error={error}
      onClose={rest.onClose}
      onSubmit={submit}
    >
      {/* 同口径：查询、官网地址、来源和类型沿用基线，不能在这里改。 */}
      <Field label="重点查询" htmlFor="seo-recheck-query">
        <Input id="seo-recheck-query" value={baseline.query} disabled />
      </Field>
      <Field label="目标官网 URL" htmlFor="seo-recheck-site">
        <Input id="seo-recheck-site" value={baseline.siteUrl} disabled />
      </Field>
      <Field label="来源 / 搜索入口" htmlFor="seo-recheck-source">
        <Input id="seo-recheck-source" value={baseline.baseline.source} disabled />
      </Field>
      <Field label="证据类型（搜索或页面）" htmlFor="seo-recheck-kind">
        <Input id="seo-recheck-kind" value={SEO_EVIDENCE_KIND_LABELS[baseline.baseline.kind]} disabled />
      </Field>
      <Field label="观察时间（上海）" htmlFor="seo-recheck-observed">
        <Input
          id="seo-recheck-observed"
          type="datetime-local"
          value={observedAt}
          onChange={(event) => setObservedAt(event.target.value)}
        />
      </Field>
      <Field label="原始证据 URL（可选）" htmlFor="seo-recheck-evidence-url">
        <Input
          id="seo-recheck-evidence-url"
          type="url"
          value={evidenceUrl}
          maxLength={500}
          onChange={(event) => setEvidenceUrl(event.target.value)}
        />
      </Field>
      <Field label="实际搜索或页面证据" htmlFor="seo-recheck-evidence-text">
        <Textarea
          id="seo-recheck-evidence-text"
          rows={3}
          value={evidenceText}
          maxLength={2000}
          onChange={(event) => setEvidenceText(event.target.value)}
        />
      </Field>
      <Field label="人工观察结果（位置或页面状态）" htmlFor="seo-recheck-observation">
        <Textarea
          id="seo-recheck-observation"
          rows={2}
          value={observation}
          maxLength={1000}
          onChange={(event) => setObservation(event.target.value)}
        />
      </Field>
    </FormDialog>
  );
}

export function SeoDeferDialog({ baseline, ...rest }: SaveProps & { baseline: SeoEvidenceView }) {
  const [reason, setReason] = useState("");
  const [nextDate, setNextDate] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit() {
    if (pending) return;
    const input = { baselineId: baseline.id, reason: reason.trim(), nextRecheckDate: nextDate };
    setPending(true);
    setError(null);
    try {
      rest.onSaved(
        await api<EvidenceView>("/api/v1/geo/seo-deferrals", { method: "POST", body: JSON.stringify(input) }),
      );
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      setPending(false);
    }
  }

  return (
    <FormDialog
      title="登记待复测安排"
      submitLabel="标记待复测"
      pending={pending}
      error={error}
      onClose={rest.onClose}
      onSubmit={submit}
    >
      <Field label="数据未更新原因" htmlFor="seo-defer-reason">
        <Textarea
          id="seo-defer-reason"
          rows={3}
          value={reason}
          maxLength={500}
          onChange={(event) => setReason(event.target.value)}
        />
      </Field>
      <Field label="下次复查日期" htmlFor="seo-defer-next">
        <Input
          id="seo-defer-next"
          type="date"
          value={nextDate}
          onChange={(event) => setNextDate(event.target.value)}
        />
      </Field>
    </FormDialog>
  );
}

export interface ContentOption {
  id: string;
  code: string;
  title: string;
}

export function NoteDialog({
  evidence,
  contents,
  ...rest
}: SaveProps & { evidence: EvidenceView; contents: ContentOption[] }) {
  const requestKey = useRequestKey();
  const [note, setNote] = useState(evidence.note?.note ?? "");
  const [contentId, setContentId] = useState("");
  const [url, setUrl] = useState(evidence.note?.execution?.url ?? "");
  const [description, setDescription] = useState(evidence.note?.execution?.description ?? "");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit() {
    if (pending) return;
    const linkedContentId = contentId || undefined;
    const link = url.trim() || undefined;
    const text = description.trim();
    if ((linkedContentId || link) && !text) {
      setError("关联了原帖或修正链接时，请填写实际执行说明");
      return;
    }
    // 没填执行说明就只保存优化建议，不记执行证据。
    const input = {
      scope: evidence.scope,
      baselineId: evidence.id,
      note: note.trim(),
      execution: text ? { description: text, contentId: linkedContentId, url: link } : null,
    };
    setPending(true);
    setError(null);
    try {
      rest.onSaved(
        await api<EvidenceView>("/api/v1/geo/notes", {
          method: "POST",
          body: JSON.stringify({ requestId: requestKey(input), ...input }),
        }),
      );
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      setPending(false);
    }
  }

  return (
    <FormDialog
      title="登记优化与执行证据"
      submitLabel="保存执行证据"
      pending={pending}
      error={error}
      onClose={rest.onClose}
      onSubmit={submit}
    >
      <Field label="优化建议" htmlFor="geo-note">
        <Textarea
          id="geo-note"
          rows={3}
          value={note}
          maxLength={1000}
          onChange={(event) => setNote(event.target.value)}
        />
      </Field>
      <Field label="关联已发布原帖（可选）" htmlFor="geo-note-content">
        <Select
          id="geo-note-content"
          value={contentId}
          onChange={(event) => setContentId(event.target.value)}
        >
          <option value="">手工登记页面修正或实际发布</option>
          {contents.map((content) => (
            <option key={content.id} value={content.id}>
              {content.code} {content.title || "（无标题）"}
            </option>
          ))}
        </Select>
      </Field>
      <Field label="修正或发布证据 URL" htmlFor="geo-note-url">
        <Input
          id="geo-note-url"
          type="url"
          value={url}
          maxLength={500}
          onChange={(event) => setUrl(event.target.value)}
        />
      </Field>
      <Field label="实际执行说明" htmlFor="geo-note-description">
        <Textarea
          id="geo-note-description"
          rows={2}
          value={description}
          maxLength={1000}
          onChange={(event) => setDescription(event.target.value)}
        />
      </Field>
    </FormDialog>
  );
}
