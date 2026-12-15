"use client";

// 编辑器内的两个 Hydrogen 创作组件：
// 1. VideoStoryboardPanel：9:16 竖屏短视频分镜脚本编辑，以及基于授权产品图片一键合成可预览发布的 MP4 短视频；
// 2. HydrogenAssistantPanel：看已选视频/图片自动写稿、按想法改写、以及 Hydrogen 发布前诊断与一键采用润色稿。

import type { AssetView, ContentDetail, GenerationJobView, SynthesizeVideoResult } from "@geo-platform/core";
import {
  type ContentAdviceOutput,
  type ContentFormat,
  isVideoMimeType,
  PUBLISH_PLACEMENT_LABELS,
  type PublishPlacement,
  type VideoScene,
  type VideoScript,
} from "@geo-platform/shared";
import { cn } from "cn";
import { useRouter } from "next/navigation";
import { useCallback, useState } from "react";
import { toast } from "sonner";
import { inProgress } from "@/components/app/generation-flow";
import {
  attemptLabel,
  failureMessage,
  type Job,
  jobFromView,
  useJobPolling,
} from "@/components/app/generation-status";
import { Panel } from "@/components/app/panel";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { api, errorMessage, type Jsonified } from "@/lib/api-client";
import { useRequestKey } from "@/lib/request-key";

export function createStarterVideoScript(title: string, body: string): VideoScript {
  const headline = (title.trim() || body.split(/[.!?\n]/)[0]?.trim() || "Meet AIGUTTA").slice(0, 70);
  return {
    hookLine: headline,
    bgmStyle: "轻快现代电子鼓点，前 3 秒强切入",
    ctaLine: "Tap link to get the official app",
    scenes: [
      {
        index: 1,
        durationSec: 3,
        shotDescription: "产品近景特写开场，突出核心外观与佩戴方式",
        overlayText: headline,
        voiceover: headline,
      },
      {
        index: 2,
        durationSec: 4,
        shotDescription: "真实使用场景切镜，展示日常便携与核心卖点",
        overlayText: "Effortless hands-free moments, anywhere.",
        voiceover: "Designed for effortless everyday wear wherever you go.",
      },
      {
        index: 3,
        durationSec: 3,
        shotDescription: "品牌卡片定格，引导点击短链或贴纸下载官方应用",
        overlayText: "Tap the link to explore more",
        voiceover: "Tap the link to get started today.",
      },
    ],
  };
}

interface VideoStoryboardPanelProps {
  detail: ContentDetail | null;
  versionId: string | null;
  title: string;
  body: string;
  videoScript: VideoScript | null;
  onChangeScript: (next: VideoScript | null) => void;
  assets: AssetView[];
  selectedAssetIds: string[];
  dirty: boolean;
  onSynthesized: (videoAsset: AssetView) => void;
}

export function VideoStoryboardPanel({
  detail,
  versionId,
  title,
  body,
  videoScript,
  onChangeScript,
  assets,
  selectedAssetIds,
  dirty,
  onSynthesized,
}: VideoStoryboardPanelProps) {
  const router = useRouter();
  const requestKey = useRequestKey();
  const imageAssets = assets.filter((a) => a.kind !== "video" && !isVideoMimeType(a.mimeType));
  const [synthImageIds, setSynthImageIds] = useState<string[]>(() => {
    const selectedImages = selectedAssetIds.filter((id) => imageAssets.some((img) => img.id === id));
    return selectedImages.length > 0
      ? selectedImages.slice(0, 4)
      : imageAssets.slice(0, 3).map((img) => img.id);
  });
  const [synthesizing, setSynthesizing] = useState(false);

  function updateScene(idx: number, patch: Partial<VideoScene>) {
    if (!videoScript) return;
    const nextScenes = videoScript.scenes.map((scene, i) =>
      i === idx ? { ...scene, ...patch, index: i + 1 } : { ...scene, index: i + 1 },
    );
    onChangeScript({ ...videoScript, scenes: nextScenes });
  }

  function addScene() {
    if (!videoScript || videoScript.scenes.length >= 6) return;
    const nextIndex = videoScript.scenes.length + 1;
    onChangeScript({
      ...videoScript,
      scenes: [
        ...videoScript.scenes,
        {
          index: nextIndex,
          durationSec: 4,
          shotDescription: "补充产品细节或用户场景镜头",
          overlayText: "Built for everyday clarity",
          voiceover: "",
        },
      ],
    });
  }

  function removeScene(idx: number) {
    if (!videoScript || videoScript.scenes.length <= 2) return;
    const nextScenes = videoScript.scenes
      .filter((_, i) => i !== idx)
      .map((scene, i) => ({ ...scene, index: i + 1 }));
    onChangeScript({ ...videoScript, scenes: nextScenes });
  }

  async function synthesizeMp4() {
    if (!detail || !versionId) {
      toast.info("请先保存草稿，再一键合成短视频");
      return;
    }
    if (dirty) {
      toast.info("请先点击底部“保存草稿”保存刚改过的文案/分镜，再合成短视频");
      return;
    }
    if (synthImageIds.length === 0) {
      toast.error("请先至少选择 1 张已获授权的产品图片作为合成底图");
      return;
    }
    setSynthesizing(true);
    const payload = {
      contentId: detail.id,
      baseVersionId: versionId,
      imageAssetIds: synthImageIds,
      ...(videoScript ? { videoScript } : {}),
    };
    try {
      const res = await api<Jsonified<SynthesizeVideoResult>>("/api/v1/generations/synthesize-video", {
        method: "POST",
        body: JSON.stringify({ requestId: requestKey(payload), ...payload }),
      });
      const hydratedAsset: AssetView = {
        ...res.videoAsset,
        licenseValidUntil: res.videoAsset.licenseValidUntil
          ? new Date(res.videoAsset.licenseValidUntil)
          : null,
      };
      onSynthesized(hydratedAsset);
      toast.success("9:16 竖屏推广短视频已合成并挂入待确认新版本，可直接播放预览！");
      router.refresh();
    } catch (failure) {
      toast.error(errorMessage(failure));
    } finally {
      setSynthesizing(false);
    }
  }

  const totalSeconds = videoScript
    ? videoScript.scenes.reduce((sum, s) => sum + (Number(s.durationSec) || 0), 0)
    : 0;

  return (
    <Panel title="9:16 短视频分镜脚本与成片合成">
      {!videoScript ? (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-dashed border-[#C5D7EE] bg-[#F7FAFF] px-4 py-3 text-sm">
          <p className="text-[#374D66]">
            当前为普通图文模式。开启短视频分镜后，可编辑逐镜花字/口播脚本，并用品牌授权图一键合成 9:16
            可预览发布的 MP4 短视频。
          </p>
          <Button
            variant="outline"
            size="sm"
            onClick={() => onChangeScript(createStarterVideoScript(title, body))}
          >
            开启 9:16 短视频分镜
          </Button>
        </div>
      ) : (
        <div className="flex flex-col gap-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-xs text-[#516582]">
              <Badge variant="outline" className="border-[#9DBCE3] bg-[#EFF6FF] text-[#165BD5]">
                共 {videoScript.scenes.length} 镜 · 约 {totalSeconds} 秒
              </Badge>
              <span>修改分镜后记得保存草稿，合成视频会自动把屏幕英文花字与字幕烧录进 1080×1920 画面。</span>
            </div>
            <Button variant="outline" size="sm" onClick={() => onChangeScript(null)}>
              切回纯图文（移除分镜）
            </Button>
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <div className="flex flex-col gap-1.5 sm:col-span-2">
              <Label htmlFor="vs-hook">黄金前 3 秒钩子（英文顶栏提示）</Label>
              <Input
                id="vs-hook"
                value={videoScript.hookLine}
                maxLength={200}
                onChange={(e) => onChangeScript({ ...videoScript, hookLine: e.target.value })}
              />
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="vs-bgm">配乐与剪辑节奏建议（中文）</Label>
              <Input
                id="vs-bgm"
                value={videoScript.bgmStyle}
                maxLength={200}
                onChange={(e) => onChangeScript({ ...videoScript, bgmStyle: e.target.value })}
              />
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="vs-cta">结尾行动引导 CTA（英文底栏胶囊）</Label>
              <Input
                id="vs-cta"
                value={videoScript.ctaLine}
                maxLength={200}
                onChange={(e) => onChangeScript({ ...videoScript, ctaLine: e.target.value })}
              />
            </div>
          </div>

          <div className="flex flex-col gap-3">
            {videoScript.scenes.map((scene, idx) => (
              <div
                key={scene.index}
                className="flex flex-col gap-2.5 rounded-lg border border-[#DCE7F5] bg-[#F9FBFF] p-3"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-bold text-[#165BD5]">第 {idx + 1} 镜</span>
                  <div className="flex items-center gap-2">
                    <Label htmlFor={`scene-dur-${idx}`} className="text-xs text-[#516582]">
                      时长（秒）
                    </Label>
                    <Input
                      id={`scene-dur-${idx}`}
                      type="number"
                      min={2}
                      max={15}
                      value={scene.durationSec}
                      onChange={(e) =>
                        updateScene(idx, {
                          durationSec: Math.min(15, Math.max(2, Number(e.target.value) || 4)),
                        })
                      }
                      className="h-7 w-16 text-xs"
                    />
                    {videoScript.scenes.length > 2 ? (
                      <button
                        type="button"
                        onClick={() => removeScene(idx)}
                        className="text-xs text-[#BF2930] hover:underline"
                      >
                        删掉此镜
                      </button>
                    ) : null}
                  </div>
                </div>
                <div className="grid gap-2 sm:grid-cols-2">
                  <div className="flex flex-col gap-1">
                    <Label htmlFor={`scene-overlay-${idx}`} className="text-xs text-[#284469]">
                      屏幕英文花字（烧录主标题，≤ 90 字）
                    </Label>
                    <Input
                      id={`scene-overlay-${idx}`}
                      value={scene.overlayText}
                      maxLength={90}
                      onChange={(e) => updateScene(idx, { overlayText: e.target.value })}
                    />
                  </div>
                  <div className="flex flex-col gap-1">
                    <Label htmlFor={`scene-shot-${idx}`} className="text-xs text-[#284469]">
                      画面与运镜指导（中文）
                    </Label>
                    <Input
                      id={`scene-shot-${idx}`}
                      value={scene.shotDescription}
                      maxLength={240}
                      onChange={(e) => updateScene(idx, { shotDescription: e.target.value })}
                    />
                  </div>
                  <div className="flex flex-col gap-1 sm:col-span-2">
                    <Label htmlFor={`scene-vo-${idx}`} className="text-xs text-[#284469]">
                      英文口播 / 副标题字幕（可选）
                    </Label>
                    <Input
                      id={`scene-vo-${idx}`}
                      value={scene.voiceover}
                      maxLength={280}
                      onChange={(e) => updateScene(idx, { voiceover: e.target.value })}
                    />
                  </div>
                </div>
              </div>
            ))}
            {videoScript.scenes.length < 6 ? (
              <div>
                <Button variant="outline" size="sm" onClick={addScene}>
                  + 添加一镜
                </Button>
              </div>
            ) : null}
          </div>

          <div className="flex flex-col gap-2.5 rounded-lg border border-[#C6DCF9] bg-[#EEF5FF] p-3.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <p className="text-sm font-bold text-[#182D4B]">
                  用品牌授权图片一键合成 9:16 推广短视频（MP4）
                </p>
                <p className="text-xs text-[#516582]">
                  严格只使用下方选中的已授权产品图合成（自动继承最短授权有效期，绝不使用爆款库外部媒体）。
                </p>
              </div>
              <Button onClick={synthesizeMp4} disabled={synthesizing || !detail}>
                {synthesizing
                  ? "正在合成 9:16 MP4…"
                  : !detail
                    ? "先保存草稿再合成视频"
                    : dirty
                      ? "先保存修改再合成"
                      : "一键合成 9:16 MP4 成片"}
              </Button>
            </div>
            {imageAssets.length > 0 ? (
              <div className="flex flex-wrap items-center gap-2">
                {imageAssets.slice(0, 8).map((img) => {
                  const picked = synthImageIds.includes(img.id);
                  return (
                    <button
                      key={img.id}
                      type="button"
                      onClick={() =>
                        setSynthImageIds((curr) =>
                          curr.includes(img.id)
                            ? curr.length > 1
                              ? curr.filter((id) => id !== img.id)
                              : curr
                            : [...curr, img.id].slice(0, 6),
                        )
                      }
                      title={img.licenseSource}
                      className={cn(
                        "relative size-14 overflow-hidden rounded-md border-2 bg-white transition-all",
                        picked ? "border-[#1677FF] shadow-sm" : "border-transparent opacity-55",
                      )}
                    >
                      {/* biome-ignore lint/performance/noImgElement: 授权图片选择缩略图 */}
                      <img src={img.url} alt="" className="size-full object-cover" />
                    </button>
                  );
                })}
              </div>
            ) : (
              <p className="text-xs text-[#8E302A]">当前还没有可选的授权产品图片，请先上传一张授权产品图。</p>
            )}
          </div>
        </div>
      )}
    </Panel>
  );
}

interface HydrogenAssistantPanelProps {
  detail: ContentDetail | null;
  selectedAssetIds: string[];
  targetPlacement?: PublishPlacement;
  canRequest: boolean;
  dirty: boolean;
  pollLimitMs: number;
  initialAdviceJob?: GenerationJobView | null;
  onOpenIdeaDialog: () => void;
  onCandidateCreated: (job: Job) => void;
}

export function HydrogenAssistantPanel({
  detail,
  selectedAssetIds,
  targetPlacement,
  canRequest,
  dirty,
  pollLimitMs,
  initialAdviceJob = null,
  onOpenIdeaDialog,
  onCandidateCreated,
}: HydrogenAssistantPanelProps) {
  const router = useRouter();
  const requestKey = useRequestKey();
  const version = detail?.currentVersion ?? null;

  const [assetHint, setAssetHint] = useState("");
  const [newAssetFormat, setNewAssetFormat] = useState<ContentFormat>("short_video");
  const [newAssetJob, setNewAssetJob] = useState<Job | null>(null);
  const [adviceFocus, setAdviceFocus] = useState("");
  const [adviceJob, setAdviceJob] = useState<Job | null>(() =>
    initialAdviceJob ? jobFromView(initialAdviceJob) : null,
  );
  const [localAdvice, setLocalAdvice] = useState<
    (ContentAdviceOutput & { model: string; analyzedAt: string }) | null
  >(version?.aiAdvice ?? null);
  const [pending, setPending] = useState<"asset" | "advice" | "adoptAdvice" | "retryAdvice" | null>(null);
  const [error, setError] = useState<string | null>(null);

  const onNewAssetProgress = useCallback(
    (latest: Job) => {
      setNewAssetJob(latest);
      if (inProgress(latest)) return;
      if (latest.status === "succeeded" && latest.contentId) {
        toast.success("Hydrogen 已识别素材并生成待确认稿件");
        router.push(`/contents/${latest.contentId}`);
      }
    },
    [router],
  );

  const onAdviceProgress = useCallback(
    (latest: Job) => {
      setAdviceJob(latest);
      if (inProgress(latest)) return;
      if (latest.status === "succeeded" && latest.contentAdvice) {
        setLocalAdvice(latest.contentAdvice);
        setAdviceJob(null);
        toast.success("Hydrogen 已完成稿件诊断并生成润色方案");
        router.refresh();
      }
    },
    [router],
  );

  useJobPolling(newAssetJob, onNewAssetProgress, pollLimitMs);
  useJobPolling(adviceJob, onAdviceProgress, pollLimitMs);

  const advice = localAdvice ?? version?.aiAdvice ?? null;
  const adviceRunning = inProgress(adviceJob) || pending === "advice";
  const newAssetRunning = inProgress(newAssetJob) || pending === "asset";

  async function generateFromSelectedAssets() {
    if (!canRequest || pending || newAssetRunning) return;
    if (selectedAssetIds.length === 0) {
      setError("请先在左侧选择或上传至少 1 份授权视频或图片素材");
      return;
    }
    if (detail && dirty) {
      setError("请先保存当前未保存的修改，再让 Hydrogen 生成新候选");
      return;
    }
    const input = {
      ...(detail ? { contentId: detail.id } : {}),
      assetIds: selectedAssetIds.slice(0, 4),
      contentFormat: detail ? (version?.contentFormat ?? "short_video") : newAssetFormat,
      ...(targetPlacement ? { targetPlacement } : {}),
      ...(assetHint.trim() ? { hint: assetHint.trim() } : {}),
    };
    setPending("asset");
    setError(null);
    try {
      const created = await api<Job>("/api/v1/generations/asset-drafts", {
        method: "POST",
        body: JSON.stringify({ requestId: requestKey(input), ...input }),
      });
      if (detail) {
        onCandidateCreated(created);
      } else {
        setNewAssetJob(created);
      }
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      setPending(null);
    }
  }

  async function startContentAdvice() {
    if (!detail || !canRequest || pending || adviceRunning) return;
    if (dirty) {
      setError("有未保存的修改：请先保存草稿，让 Hydrogen 诊断最新内容");
      return;
    }
    const input = {
      contentId: detail.id,
      ...(targetPlacement ? { targetPlacement } : {}),
      ...(adviceFocus.trim() ? { focusNote: adviceFocus.trim() } : {}),
    };
    setPending("advice");
    setError(null);
    try {
      const created = await api<Job>("/api/v1/generations/content-advices", {
        method: "POST",
        body: JSON.stringify({ requestId: requestKey(input), ...input }),
      });
      setAdviceJob(created);
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      setPending(null);
    }
  }

  async function retryAdvice() {
    if (!adviceJob || pending) return;
    setPending("retryAdvice");
    setError(null);
    try {
      const requeued = await api<Job>(`/api/v1/generations/${adviceJob.id}/retry`, { method: "POST" });
      setAdviceJob(requeued);
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      setPending(null);
    }
  }

  async function adoptAdvice() {
    if (!detail || !version || pending) return;
    if (dirty) {
      setError("有未保存的修改，请先保存或刷新后再采用润色稿");
      return;
    }
    setPending("adoptAdvice");
    setError(null);
    try {
      await api("/api/v1/generations/content-advices/adopt", {
        method: "POST",
        body: JSON.stringify({ contentId: detail.id, baseVersionId: version.id }),
      });
      setLocalAdvice(null);
      toast.success("已采用 Hydrogen 润色方案并生成待确认新版本");
      router.refresh();
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      setPending(null);
    }
  }

  return (
    <Panel title="Hydrogen 智能创作与诊断">
      {!canRequest ? (
        <p className="text-xs text-muted-foreground">当前账号没有发起 AI 生成的权限。</p>
      ) : !detail ? (
        <div className="flex flex-col gap-3 text-xs">
          <p className="text-[#374D66]">
            上传或选好授权视频/产品图后，可让 Hydrogen 直接观看画面并生成英文标题、正文、标签与 9:16
            分镜脚本。
          </p>
          <div className="grid grid-cols-2 gap-1.5">
            <button
              type="button"
              onClick={() => setNewAssetFormat("short_video")}
              className={cn(
                "rounded border px-2 py-1.5 font-medium",
                newAssetFormat === "short_video"
                  ? "border-[#1677FF] bg-[#EAF3FF] text-[#165BD5]"
                  : "border-border",
              )}
            >
              短视频文案 + 分镜
            </button>
            <button
              type="button"
              onClick={() => setNewAssetFormat("image_post")}
              className={cn(
                "rounded border px-2 py-1.5 font-medium",
                newAssetFormat === "image_post"
                  ? "border-[#1677FF] bg-[#EAF3FF] text-[#165BD5]"
                  : "border-border",
              )}
            >
              图文帖文案
            </button>
          </div>
          <Input
            value={assetHint}
            maxLength={200}
            placeholder="可选补充：受众或重点场景（如通勤免提记录）"
            onChange={(e) => setAssetHint(e.target.value)}
            className="h-8 text-xs"
          />
          <Button
            size="sm"
            onClick={generateFromSelectedAssets}
            disabled={selectedAssetIds.length === 0 || newAssetRunning}
          >
            {newAssetRunning
              ? "Hydrogen 正在识别素材出稿…"
              : selectedAssetIds.length === 0
                ? "先在左侧选择视频或图片"
                : "用 Hydrogen 识别素材一键出稿"}
          </Button>
          {newAssetJob?.status === "failed" ? (
            <p className="text-[#8E302A]">{failureMessage(newAssetJob)}</p>
          ) : null}
          {error ? <p className="text-[#BF2930]">{error}</p> : null}
        </div>
      ) : (
        <div className="flex flex-col gap-3.5 text-xs">
          <div className="flex flex-col gap-2 rounded-md border border-[#E1ECFB] bg-[#F7FAFF] p-2.5">
            <p className="font-bold text-[#182D4B]">快速创作动作</p>
            <div className="flex flex-wrap gap-2">
              <Button
                size="sm"
                variant="outline"
                onClick={onOpenIdeaDialog}
                disabled={dirty}
                title={dirty ? "请先保存未保存的修改" : undefined}
              >
                按想法改写 / 生成分镜
              </Button>
              <Button
                size="sm"
                variant="outline"
                onClick={generateFromSelectedAssets}
                disabled={dirty || selectedAssetIds.length === 0 || pending !== null}
                title={
                  dirty
                    ? "请先保存未保存的修改"
                    : selectedAssetIds.length === 0
                      ? "请先选择至少一份视频或图片"
                      : undefined
                }
              >
                {pending === "asset" ? "正在提交…" : "看已选视频/图片重写"}
              </Button>
            </div>
            {selectedAssetIds.length > 0 ? (
              <Input
                value={assetHint}
                maxLength={200}
                placeholder="看素材重写时的补充侧重点（可选）"
                onChange={(e) => setAssetHint(e.target.value)}
                className="h-7 bg-white text-xs"
              />
            ) : null}
          </div>

          <div className="flex flex-col gap-2 rounded-md border border-[#D5E4FA] bg-white p-2.5">
            <div className="flex items-center justify-between gap-2">
              <span className="font-bold text-[#182D4B]">发布前诊断与改稿建议</span>
              {targetPlacement ? (
                <Badge variant="outline" className="text-[11px]">
                  按 {PUBLISH_PLACEMENT_LABELS[targetPlacement]} 诊断
                </Badge>
              ) : null}
            </div>
            <Textarea
              value={adviceFocus}
              rows={2}
              maxLength={200}
              disabled={adviceRunning}
              placeholder="可选诉求：如“强化前 3 秒留存钩子”“精简到适合 X 发布”…"
              onChange={(e) => setAdviceFocus(e.target.value)}
              className="text-xs"
            />
            <Button
              size="sm"
              onClick={startContentAdvice}
              disabled={adviceRunning || dirty || pending !== null}
            >
              {adviceRunning
                ? "Hydrogen 正在看稿与素材…"
                : dirty
                  ? "先保存草稿再诊断"
                  : advice
                    ? "重新用 Hydrogen 诊断"
                    : "让 Hydrogen 诊断并给润色稿"}
            </Button>

            {adviceRunning && adviceJob ? (
              <p className="text-[#165BD5]">
                {attemptLabel(adviceJob)} · Hydrogen 正在核对文案吸引力、GEO 关键词、素材契合度与产品事实合规…
              </p>
            ) : null}

            {adviceJob?.status === "failed" ? (
              <div className="flex items-center justify-between gap-2 rounded bg-[#FFF2F0] p-2 text-[#8E302A]">
                <span>{failureMessage(adviceJob)}</span>
                <Button size="sm" variant="outline" onClick={retryAdvice} disabled={pending !== null}>
                  重试
                </Button>
              </div>
            ) : null}

            {advice ? (
              <div className="mt-1 flex flex-col gap-2.5 border-t border-[#E6EEF8] pt-2.5">
                <div className="rounded bg-[#F2F7FF] p-2 text-[#182D4B]">
                  <p className="font-bold">总评（{advice.model}）</p>
                  <p className="mt-0.5 leading-relaxed">{advice.overallSummary}</p>
                </div>

                {advice.improvements.length > 0 ? (
                  <div>
                    <p className="font-bold text-[#1157A3]">具体优化建议</p>
                    <ul className="mt-1 flex flex-col gap-1 text-[#284469]">
                      {advice.improvements.map((item) => (
                        <li key={item}>· {item}</li>
                      ))}
                    </ul>
                  </div>
                ) : null}

                {advice.complianceChecks.length > 0 ? (
                  <div>
                    <p className="font-bold text-[#6F450D]">事实与风险核查</p>
                    <ul className="mt-1 flex flex-col gap-1 text-[#6F450D]">
                      {advice.complianceChecks.map((item) => (
                        <li key={item}>· {item}</li>
                      ))}
                    </ul>
                  </div>
                ) : null}

                {advice.strengths.length > 0 ? (
                  <div>
                    <p className="font-bold text-[#146B49]">当前亮点</p>
                    <ul className="mt-1 flex flex-col gap-1 text-[#374D66]">
                      {advice.strengths.map((item) => (
                        <li key={item}>· {item}</li>
                      ))}
                    </ul>
                  </div>
                ) : null}

                <div className="flex flex-col gap-1.5 rounded-md border border-[#C6DCF9] bg-[#F8FBFF] p-2.5">
                  <p className="font-bold text-[#165BD5]">
                    Hydrogen 备选润色英文稿
                    {advice.suggestedVideoScript ? "（含优化后 9:16 分镜）" : ""}
                  </p>
                  {advice.rewrittenTitle ? (
                    <p className="font-bold text-[#19283A]">{advice.rewrittenTitle}</p>
                  ) : null}
                  <p className="max-h-36 overflow-y-auto whitespace-pre-wrap text-[#19283A]">
                    {advice.rewrittenBody}
                  </p>
                  {advice.suggestedHashtags.length > 0 ? (
                    <p className="text-[#516582]">{advice.suggestedHashtags.join(" ")}</p>
                  ) : null}
                  <Button
                    size="sm"
                    onClick={adoptAdvice}
                    disabled={dirty || pending !== null}
                    className="mt-1 w-full"
                  >
                    {pending === "adoptAdvice" ? "正在采用…" : "一键采用此润色方案（生成待确认新版本）"}
                  </Button>
                </div>
              </div>
            ) : null}
          </div>

          {error ? (
            <p role="alert" className="text-[#BF2930]">
              {error}
            </p>
          ) : null}
        </div>
      )}
    </Panel>
  );
}
