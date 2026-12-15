"use client";

// 爆款库的“数据来源与导入”（管理员）：保存采集工具（instaHub）的目录，并把最新导出导入进来。
// 导入只读取采集工具已经导出、下载好的文件，不替它采集或下载；重复导入不会产生重复记录。

import type { ViralFunnelReport, ViralImportResult, ViralSourceView } from "@geo-platform/core";
import { useRouter } from "next/navigation";
import { type ReactNode, useState } from "react";
import { toast } from "sonner";
import { Notice } from "@/components/app/notice";
import { Panel } from "@/components/app/panel";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { api, errorMessage, type Jsonified } from "@/lib/api-client";
import { formatStamp } from "@/lib/format";
import { generateUuid } from "@/lib/request-key";

/** 上一次导入的结果，连同一句该接着做什么的提醒。 */
export function importSummary(result: Jsonified<ViralImportResult>): ReactNode {
  return (
    <div className="flex flex-col gap-2">
      <p>
        上次导入：{formatStamp(result.importedAt)} · 读取 {result.read} 条（新增 {result.created}，更新{" "}
        {result.updated}，跳过 {result.skipped}）；新复制图片和视频 {result.mediaCopied} 个；同步有效评论{" "}
        {result.commentsImported} 条；新增达人 {result.creatorsCreated} 位
        {result.unranked > 0 ? `；${result.unranked} 条不在这次的榜单上，不再算爆款` : ""}。
      </p>
      {result.hotWithoutVideo > 0 ? (
        <Notice tone="warning">
          爆款里有 {result.hotWithoutVideo} 条视频帖还没有下载视频，现在只能在卡片上看到文案。在 instaHub
          里对榜单执行下载，再回来点一次“从 instaHub 导入”，视频就会出现在这里。
        </Notice>
      ) : null}
    </div>
  );
}

interface ViralAdminPanelProps {
  source: Jsonified<ViralSourceView>;
  /** 还没导入过时为空 */
  lastImport: Jsonified<ViralImportResult> | null;
  funnelReport?: Jsonified<ViralFunnelReport> | null;
}

export function ViralAdminPanel({ source, lastImport, funnelReport = null }: ViralAdminPanelProps) {
  const router = useRouter();
  const [dir, setDir] = useState(source.dir ?? "");
  const [pending, setPending] = useState<"save" | "import" | null>(null);
  const [error, setError] = useState<string | null>(null);

  /** 导入读的是保存好的目录：输入框里改了还没保存时先别导入，免得导进来的是另一个目录的数据。 */
  const unsaved = dir.trim() !== (source.dir ?? "");
  /** 目录来自环境变量时，原样保存一次就改成页面保存的值。 */
  const saved = !unsaved && source.from === "setting";

  async function saveSource() {
    if (pending) return;
    setPending("save");
    setError(null);
    try {
      await api("/api/v1/viral/source", { method: "PUT", body: JSON.stringify({ dir }) });
      toast.success("数据来源目录已保存");
      router.refresh();
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      setPending(null);
    }
  }

  async function runImport() {
    if (pending || unsaved || !source.dir) return;
    setPending("import");
    setError(null);
    try {
      // 每点一次都是一次新的导入（上一次超时了也要能重来），所以每次用一个新的幂等键。
      const result = await api<Jsonified<ViralImportResult>>("/api/v1/viral/import", {
        method: "POST",
        body: JSON.stringify({ requestId: generateUuid() }),
      });
      toast.success(
        `导入完成：新增 ${result.created} 条，更新 ${result.updated} 条，同步有效评论 ${result.commentsImported} 条`,
      );
      router.refresh();
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      setPending(null);
    }
  }

  return (
    // 空列表的提示链接到这里；Panel 不接收 id，所以套一层。
    <div id="viral-source">
      <Panel
        title="数据来源与导入"
        description="填 instaHub 的 pc 目录（里面有 out 和 media）的绝对路径。导入只读取采集工具已经导出、下载好的文件，不会去平台上抓取。"
      >
        <form
          className="flex flex-wrap items-end gap-3"
          // 表单里只有“保存目录”一个提交按钮；回车保存目录。
          onSubmit={(event) => {
            event.preventDefault();
            void saveSource();
          }}
        >
          <div className="flex min-w-[280px] flex-1 flex-col gap-1">
            <Label htmlFor="viral-source-dir">instaHub 的 pc 目录</Label>
            <Input
              id="viral-source-dir"
              value={dir}
              placeholder="/Users/你/instahub/pc"
              spellCheck={false}
              onChange={(event) => setDir(event.target.value)}
              className="h-9"
            />
          </div>
          <Button type="submit" variant="outline" disabled={pending !== null || !dir.trim() || saved}>
            {pending === "save" ? "正在保存…" : "保存目录"}
          </Button>
          <span title={unsaved ? "输入框里的目录还没保存：先保存，再导入" : undefined}>
            <Button
              type="button"
              onClick={runImport}
              disabled={pending !== null || unsaved || !source.dir}
              className="disabled:opacity-100"
            >
              {pending === "import" ? "正在导入…" : "从 instaHub 导入"}
            </Button>
          </span>
        </form>

        <div className="mt-3 flex flex-col gap-2 text-sm text-muted-foreground">
          <p>
            当前读取的目录：
            {source.dir ? (
              <>
                <span className="break-all text-foreground">{source.dir}</span>
                {source.from === "env"
                  ? "（来自环境变量 INSTAHUB_DIR；原样点一次“保存目录”后，就以页面保存的为准）"
                  : ""}
              </>
            ) : (
              "还没有配置。保存上面的目录，或在环境变量里设置 INSTAHUB_DIR。"
            )}
          </p>
          {lastImport ? importSummary(lastImport) : <p>还没有导入过。</p>}
        </div>

        {error ? (
          <p role="alert" className="mt-3 text-sm text-[#BF2930]">
            {error}
          </p>
        ) : null}

        {funnelReport && funnelReport.totalActivePosts > 0 ? (
          <div className="mt-5 border-t border-[#E6EEF8] pt-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-sm font-bold text-[#182D4B]">
                📊 渠道与关键词入池转化漏斗（总在库 {funnelReport.totalActivePosts} 帖 · 低粉爆款率{" "}
                {funnelReport.lowFollowerViralRate}% · 带转化钩子 {funnelReport.commerceCtaPosts} 帖）
              </h3>
              <span className="text-xs text-muted-foreground">
                沉淀达人 {funnelReport.totalCreators} 位（已认领/建联{" "}
                {funnelReport.claimedOrContactedCreators} · 已淘汰 {funnelReport.declinedCreators}）
              </span>
            </div>

            {funnelReport.byPlatform.length > 0 ? (
              <div className="mt-2.5 grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
                {funnelReport.byPlatform.map((b) => (
                  <div
                    key={b.key}
                    className="rounded-md border border-[#DCE7F5] bg-[#F8FBFF] px-3 py-2 text-xs"
                  >
                    <p className="font-bold text-[#182D4B]">{b.label}</p>
                    <p className="mt-0.5 text-[#516582] tabular-nums">
                      抓取 {b.totalPosts} · 低粉爆款 {b.lowFollowerViralCount} ({b.lowFollowerViralRate}%) ·
                      钩子 {b.commerceCtaCount} · 达人 {b.creatorsCount}
                    </p>
                  </div>
                ))}
              </div>
            ) : null}

            {funnelReport.zeroYieldSources.length > 0 ? (
              <div className="mt-3 rounded-md border border-[#F6C88A] bg-[#FFF8EE] px-3 py-2 text-xs text-[#8A4B08]">
                <strong>⚠️ 低效采集词淘汰提醒（抓取 ≥ 3 条仍 0 低粉爆款且 0 转化钩子）：</strong>{" "}
                {funnelReport.zeroYieldSources
                  .slice(0, 8)
                  .map((s) => `${s.label}（${s.totalPosts}条）`)
                  .join("、")}
              </div>
            ) : null}
          </div>
        ) : null}
      </Panel>
    </div>
  );
}
