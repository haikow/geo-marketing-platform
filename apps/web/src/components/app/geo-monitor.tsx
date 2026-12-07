"use client";

// GEO 监测优化页（PRD 3.6；交互原型 05）：SEO 搜索证据与 GEO 回答证据两个页签、证据列表和证据详情。
// 提及率、可比差值这些口径都由 core 算好，这里只负责显示；没有有效回答时显示「—」。

import type { EvidenceView, GeoEvidenceView, SeoEvidenceView } from "@geo-platform/core";
import { GEO_MARK_LABELS, GEO_SAMPLE_STATUS_LABELS, SEO_EVIDENCE_KIND_LABELS } from "@geo-platform/shared";
import { cn } from "cn";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { toast } from "sonner";
import { AppDialog } from "@/components/app/app-dialog";
import { cellClassName, DataTable } from "@/components/app/data-table";
import {
  type ContentOption,
  GeoBaselineDialog,
  NoteDialog,
  SeoBaselineDialog,
  SeoDeferDialog,
  SeoRecheckDialog,
} from "@/components/app/geo-dialogs";
import { PageHeader } from "@/components/app/page-header";
import { Panel } from "@/components/app/panel";
import { Button } from "@/components/ui/button";
import { formatStamp } from "@/lib/format";

export type EvidenceScope = "seo" | "geo";

interface GeoMonitorProps {
  scope: EvidenceScope;
  items: EvidenceView[];
  /** 地址栏里选中的那条证据；有值就打开详情 */
  selected: EvidenceView | null;
  /** 保存执行证据时可以关联的本人稿件 */
  contents: ContentOption[];
  canWrite: boolean;
}

const COPY = {
  seo: {
    register: "登记搜索基线",
    notice: "站长数据未接入。下方为人工观察记录，独立于站长平均位置。",
  },
  geo: {
    register: "登记 AI 基线",
    notice: "联网 AI 人工记录。品牌提及率按有效答案计算。",
  },
} as const;

function statusLabel(status: EvidenceView["status"]): string {
  return {
    not_rechecked: "未复测",
    pending_recheck: "待复测",
    rechecked: "已复测",
    not_comparable: "不可比",
  }[status];
}

/** 提及率：没有有效回答时显示「—」，真实的零才显示 0%（设计说明 05.03）。 */
function rate(value: number | null): string {
  return value === null ? "—" : `${Math.round(value * 100)}%`;
}

/** 百分点差：本期减基线，上涨带加号。 */
function points(value: number | null): string {
  if (value === null) return "—";
  const pct = Math.round(value * 100);
  return `${pct > 0 ? "+" : ""}${pct}%`;
}

function clip(text: string, max = 160): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max)}…` : flat;
}

function EvidenceLink({ url }: { url: string | null }) {
  if (!url || !/^https?:\/\//.test(url)) return <span className="text-[#516582]">—</span>;
  return (
    <a href={url} target="_blank" rel="noopener noreferrer" className="text-[#095DC2] hover:underline">
      查看原始证据 ↗
    </a>
  );
}

function GeoSummaryLine({ view }: { view: GeoEvidenceView }) {
  const summary = view.summary;
  const incomparable = view.status === "not_comparable";
  return (
    <div className={cn("text-sm", incomparable ? "text-[#6F450D]" : "text-foreground")}>
      <p>
        问题数 {summary.questionCount} · 基线有效回答 {summary.baselineValid} · 基线提及率{" "}
        {rate(summary.baselineRate)} · 本期有效回答 {summary.currentValid} · 本期提及率{" "}
        {rate(summary.currentRate)} · 可比差值 {points(summary.delta)}。
        {summary.insufficient ? "样本不足，仅供观察。" : ""}
      </p>
      {incomparable ? <p>采样条件与基线不同，不计算可比差值。</p> : null}
    </div>
  );
}

type FormKind = "baseline" | "recheck" | "defer" | "note" | null;

/** GEO 证据的基线与各次复查：条件、回答、提及与引用。 */
function GeoSampleRows({ view }: { view: GeoEvidenceView }) {
  return (
    <DataTable head={["批次", "条件 / 入口", "时间（上海）", "原始证据", "人工观察 / 引用"]}>
      {[view.baseline, ...view.rechecks].map((sample) => (
        <tr key={sample.id}>
          <td className={cellClassName("w-16")}>{sample.phase === "baseline" ? "基线" : "复查"}</td>
          <td className={cellClassName("max-w-[300px]")}>
            <div className="break-words">
              {view.question} · {sample.entry} · {sample.entryVersion} · {sample.conditions}
            </div>
            {sample.status === "valid" && sample.answerText ? (
              <div className="mt-1 text-[13px] text-[#516582]" title={sample.answerText}>
                {clip(sample.answerText)}
              </div>
            ) : null}
          </td>
          <td className={cellClassName("whitespace-nowrap tabular-nums")}>
            {formatStamp(sample.observedAt)}
          </td>
          <td className={cellClassName("whitespace-nowrap")}>
            <EvidenceLink url={sample.evidenceUrl} />
          </td>
          <td className={cellClassName("max-w-[280px]")}>
            {sample.status === "valid" ? (
              <span>{GEO_MARK_LABELS[sample.mentioned]}</span>
            ) : (
              <span>本期无有效回答（{GEO_SAMPLE_STATUS_LABELS[sample.status]}）</span>
            )}
            <span className="text-[#516582]">
              {" · "}
              {sample.citations.length > 0
                ? sample.citations.map((citation) => (
                    <span key={citation} className="block break-all">
                      引用：{citation}
                    </span>
                  ))
                : "无引用"}
            </span>
          </td>
        </tr>
      ))}
    </DataTable>
  );
}

/** SEO 证据的基线与各次复查：来源、证据类型与人工观察。 */
function SeoSampleRows({ view }: { view: SeoEvidenceView }) {
  return (
    <DataTable head={["批次", "条件 / 来源", "时间（上海）", "原始证据", "人工观察 / 引用"]}>
      {[view.baseline, ...view.rechecks].map((sample) => (
        <tr key={sample.id}>
          <td className={cellClassName("w-16")}>{sample.phase === "baseline" ? "基线" : "复查"}</td>
          <td className={cellClassName("max-w-[300px]")}>
            <div className="break-words">
              {view.query} · {sample.source} · {SEO_EVIDENCE_KIND_LABELS[sample.kind]} · {view.siteUrl}
            </div>
            <div className="mt-1 text-[13px] text-[#516582]" title={sample.evidenceText}>
              {clip(sample.evidenceText)}
            </div>
          </td>
          <td className={cellClassName("whitespace-nowrap tabular-nums")}>
            {formatStamp(sample.observedAt)}
          </td>
          <td className={cellClassName("whitespace-nowrap")}>
            <EvidenceLink url={sample.evidenceUrl} />
          </td>
          <td className={cellClassName("max-w-[280px]")}>{sample.observation}</td>
        </tr>
      ))}
    </DataTable>
  );
}

export function GeoMonitor({ scope, items, selected, contents, canWrite }: GeoMonitorProps) {
  const router = useRouter();
  const [form, setForm] = useState<FormKind>(null);
  const listHref = `/geo?tab=${scope}`;
  const detailHref = (id: string) => `${listHref}&evidence=${encodeURIComponent(id)}`;

  function openEvidence(id: string) {
    router.push(detailHref(id));
  }

  /** 保存成功：关掉表单，打开（或刷新）这条证据的详情。 */
  function saved(view: EvidenceView, message: string) {
    setForm(null);
    toast.success(message);
    if (selected?.id === view.id) router.refresh();
    else openEvidence(view.id);
  }

  const blockedTitle = canWrite ? undefined : "当前身份不能登记监测证据";

  return (
    <div className="flex flex-col gap-5">
      <PageHeader title="GEO 监测优化" description="美国 · en-US · 手工登记证据与同口径复查">
        <span title={blockedTitle}>
          <Button disabled={!canWrite} onClick={() => setForm("baseline")}>
            {COPY[scope].register}
          </Button>
        </span>
      </PageHeader>

      <div className="flex gap-2">
        {(
          [
            ["seo", "SEO 搜索证据"],
            ["geo", "GEO 回答证据"],
          ] as const
        ).map(([target, label]) => (
          <Link
            key={target}
            href={`/geo?tab=${target}`}
            aria-current={scope === target ? "page" : undefined}
            className={cn(
              "rounded-md px-4 py-2 text-sm font-medium",
              scope === target
                ? "bg-primary text-primary-foreground"
                : "bg-card text-[#17385F] hover:bg-[#F1F6FC]",
            )}
          >
            {label}
          </Link>
        ))}
      </div>

      <Panel title="证据列表">
        <p className="mb-4 text-sm text-foreground">{COPY[scope].notice}</p>
        <DataTable
          head={["查询 / 问题", "来源 / 入口", "基线时间", "复查状态", "操作"]}
          empty={items.length === 0 ? "暂无记录" : undefined}
        >
          {items.map((item) => (
            <tr key={item.id}>
              <td className={cellClassName("max-w-[360px]")}>{item.title}</td>
              <td className={cellClassName()}>{item.source}</td>
              <td className={cellClassName("whitespace-nowrap tabular-nums")}>
                {formatStamp(item.baselineAt)}
              </td>
              <td className={cellClassName()}>
                <span
                  className={cn(
                    "rounded px-2 py-0.5 text-xs",
                    item.status === "not_comparable" || item.status === "pending_recheck"
                      ? "bg-[#FFF7E8] text-[#6F450D]"
                      : "bg-[#EAF2FF] text-[#1157A3]",
                  )}
                >
                  {statusLabel(item.status)}
                </span>
              </td>
              <td className={cellClassName()}>
                <Button variant="outline" size="sm" onClick={() => openEvidence(item.id)}>
                  查看证据
                </Button>
              </td>
            </tr>
          ))}
        </DataTable>
      </Panel>

      {selected ? (
        <AppDialog
          open
          onOpenChange={(next) => {
            // 详情靠地址栏里的编号打开；关掉就去掉它，从别处回来还能再打开。
            if (!next) router.push(listHref);
          }}
          title={`证据详情 · ${selected.code}`}
          className="sm:max-w-[860px]"
          footerLeft={
            <Button variant="outline" onClick={() => router.push(listHref)}>
              关闭
            </Button>
          }
          footer={
            <>
              <span title={blockedTitle}>
                <Button variant="outline" disabled={!canWrite} onClick={() => setForm("note")}>
                  保存优化及执行证据
                </Button>
              </span>
              <span title={blockedTitle}>
                <Button variant="outline" disabled={!canWrite} onClick={() => setForm("recheck")}>
                  登记同口径复查
                </Button>
              </span>
              {selected.scope === "seo" ? (
                <span title={blockedTitle}>
                  <Button variant="outline" disabled={!canWrite} onClick={() => setForm("defer")}>
                    数据未更新 / 待复测
                  </Button>
                </span>
              ) : null}
              <Button
                variant="outline"
                render={<Link href={`/?cite=${selected.scope}:${selected.id}`} />}
                nativeButton={false}
              >
                在新选题中引用
              </Button>
            </>
          }
        >
          {selected.scope === "geo" ? <GeoSummaryLine view={selected} /> : null}
          {selected.scope === "seo" && selected.pending ? (
            <p className="text-sm text-[#6F450D]">
              数据未更新，待复测：{selected.pending.reason}。下次复查 {selected.pending.nextRecheckDate}。
            </p>
          ) : null}
          {selected.scope === "geo" ? <GeoSampleRows view={selected} /> : <SeoSampleRows view={selected} />}

          <p className="font-bold text-foreground">优化建议</p>
          <p className="text-sm text-foreground">{selected.note?.note ?? "暂无优化建议"}</p>
          {selected.note?.execution ? (
            <DataTable head={["执行说明", "记录时间", "查看原始证据"]}>
              <tr>
                <td className={cellClassName("max-w-[360px]")}>
                  {selected.note.execution.description}
                  {selected.note.execution.contentId ? (
                    <Link
                      href={`/contents/${selected.note.execution.contentId}`}
                      className="ml-2 text-[#095DC2] hover:underline"
                    >
                      {selected.note.execution.contentCode ?? "查看稿件"}
                    </Link>
                  ) : null}
                </td>
                <td className={cellClassName("whitespace-nowrap tabular-nums")}>
                  {formatStamp(selected.note.execution.recordedAt)}
                </td>
                <td className={cellClassName("whitespace-nowrap")}>
                  <EvidenceLink url={selected.note.execution.url} />
                </td>
              </tr>
            </DataTable>
          ) : (
            <p className="text-sm text-[#516582]">暂无执行证据</p>
          )}
        </AppDialog>
      ) : null}

      {form === "baseline" ? (
        scope === "geo" ? (
          <GeoBaselineDialog onClose={() => setForm(null)} onSaved={(view) => saved(view, "基线已保存")} />
        ) : (
          <SeoBaselineDialog onClose={() => setForm(null)} onSaved={(view) => saved(view, "基线已保存")} />
        )
      ) : null}
      {form === "recheck" && selected ? (
        selected.scope === "geo" ? (
          <GeoBaselineDialog
            baseline={{ sample: selected.baseline, question: selected.question }}
            onClose={() => setForm(null)}
            onSaved={(view) => saved(view, "复查已保存")}
          />
        ) : (
          <SeoRecheckDialog
            baseline={selected}
            onClose={() => setForm(null)}
            onSaved={(view) => saved(view, "复查已保存")}
          />
        )
      ) : null}
      {form === "defer" && selected ? (
        selected.scope === "seo" ? (
          <SeoDeferDialog
            baseline={selected}
            onClose={() => setForm(null)}
            onSaved={(view) => saved(view, "已标记待复测")}
          />
        ) : null
      ) : null}
      {form === "note" && selected ? (
        <NoteDialog
          evidence={selected}
          contents={contents}
          onClose={() => setForm(null)}
          onSaved={(view) => saved(view, "优化建议与执行证据已保存")}
        />
      ) : null}
    </div>
  );
}
