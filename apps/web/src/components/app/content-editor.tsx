"use client";

// 编辑器（PRD 3.4.4 / 3.4.7；交互原型 03、274-360）：同页编辑文案、选图、看版本与发布证据、填发布设置、
// 选择发布目的并确认发布。保存和确认发布固定在底部的操作栏里，页面再长也一直看得到。
// 保存走并发计数：别人或另一个标签页改过之后，这里的保存会被拒绝，需要刷新。
// 外层保留要跨“重新挂载”的状态（刚保存过、上传的新图、确认发布的进度）；
// 内层表单在服务端数据变化后以最新版本重新挂载。

import type {
  AssetView,
  ChannelAccountView,
  ContentDetail,
  EffectiveCatalog,
  GenerationJobView,
  MasterLinkView,
  PromotionBindingView,
  PromotionPlatformView,
  PublishTaskSummary,
} from "@geo-platform/core";
import {
  APPROVAL_STATUS_LABELS,
  type AppPromotionConfig,
  isVideoMimeType,
  LIMITS,
  PROMOTION_ENTRY_LABELS,
  PROMOTION_MODE_LABELS,
  type PromotionEntryType,
  type PromotionMode,
  PUBLISH_MODE_LABELS,
  PUBLISH_PLACEMENT_LABELS,
  SOURCE_TYPE_LABELS,
  type VideoScript,
} from "@geo-platform/shared";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { AssetPickerDialog, licenseLabel } from "@/components/app/asset-picker-dialog";
import { ConfirmPublishDialog, type ResolvedConfirmTarget } from "@/components/app/confirm-publish-dialog";
import { CreativeIdeaDialogs } from "@/components/app/creative-idea-dialogs";
import { cellClassName, DataTable } from "@/components/app/data-table";
import type { Job } from "@/components/app/generation-status";
import { HydrogenAssistantPanel, VideoStoryboardPanel } from "@/components/app/hydrogen-editor-panels";
import { Notice } from "@/components/app/notice";
import { PageHeader } from "@/components/app/page-header";
import { Panel } from "@/components/app/panel";
import {
  DerivedLinksDialog,
  DevicePreviewDialog,
  PlatformDictionaryDialog,
  PromotionBindDialog,
  PromotionConfigDialog,
} from "@/components/app/promotion-bind-dialogs";
import {
  defaultPlacementForPlatform,
  PublishSettings,
  type PublishTargetDraft,
  resolveTargetSchedule,
} from "@/components/app/publish-settings";
import { StatusPill, taskPill, versionPill } from "@/components/app/status-pill";
import { VersionSnapshotDialog } from "@/components/app/version-snapshot-dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { api, errorMessage } from "@/lib/api-client";
import { taskHref } from "@/lib/links";
import { copyTextToClipboard, generateUuid, useRequestKey } from "@/lib/request-key";
import { noteTaskHint } from "@/lib/task-hint";

interface ContentEditorProps {
  detail: ContentDetail | null;
  assets: AssetView[];
  account: ChannelAccountView | null;
  accounts?: ChannelAccountView[];
  tasks: PublishTaskSummary[];
  canConfirmPublish: boolean;
  isAdmin?: boolean;
  catalog: EffectiveCatalog | null;
  /** 有没有发起 AI 生成的资格：决定“修改想法”能不能用 */
  canRequest: boolean;
  /** 等生成结果最多等多久，由模型配置里的超时时间决定 */
  pollLimitMs: number;
  /** 这篇稿件当天还没处理完的“修改想法”候选；没有就是 null */
  candidateJob: GenerationJobView | null;
  /** 这篇稿件当天还没处理完的 Hydrogen 诊断建议任务 */
  adviceJob?: GenerationJobView | null;
  /** 稿件当前生效的 App 推广入口；没有就是普通内容 */
  binding: PromotionBindingView | null;
  /** 稿件对应的唯一智能主推广链接及全平台派生地址 */
  masterLink?: MasterLinkView | null;
  /** 推广平台字典（7 个预置平台 + 自定义平台） */
  platforms?: PromotionPlatformView[];
  /** 受控后台维护的 App 推广接入配置；还没配置时为空 */
  promotionConfig: AppPromotionConfig | null;
}

/** 交给确认弹窗的一份“要确认什么”：版本、方式和时间在打开弹窗那一刻固定下来。 */
interface PendingConfirm {
  code: string;
  sourceType: "manual" | "ai";
  version: NonNullable<ContentDetail["currentVersion"]>;
  targets: ResolvedConfirmTarget[];
  /** 确认那一刻稿件绑定的推广入口；普通内容为空 */
  promotion: {
    entryType: PromotionEntryType;
    entryCode: string;
    mode: PromotionMode;
    integrationStatus: AppPromotionConfig["integrationStatus"];
    masterCode: string | null;
    configVersion: number | null;
    verificationStatus: "pending_test" | "verified" | null;
  } | null;
}

interface ConfirmFailure {
  message: string;
  /** 夏令时造成的重复时刻：除了提示，还要让员工回到时间输入处选偏移 */
  ambiguous: boolean;
}

/** 新建稿件保存后是整页跳转，组件状态会丢；“刚保存”记在这里带到详情页。 */
const JUST_SAVED_FLAG = "geo.content.justSaved";

export function ContentEditor({
  detail,
  assets: initialAssets,
  account,
  accounts,
  tasks,
  canConfirmPublish,
  isAdmin = false,
  catalog,
  canRequest,
  pollLimitMs,
  candidateJob,
  adviceJob = null,
  binding,
  masterLink = null,
  platforms = [],
  promotionConfig,
}: ContentEditorProps) {
  const router = useRouter();
  const [justSaved, setJustSaved] = useState(false);
  // 上传成功的新图/视频：页面刷新前先记在这里，弹窗和预览立刻能用。
  const [uploaded, setUploaded] = useState<AssetView[]>([]);
  const [confirmRequest, setConfirmRequest] = useState<PendingConfirm | null>(null);
  const [confirmCreated, setConfirmCreated] = useState(false);
  const [failure, setFailure] = useState<ConfirmFailure | null>(null);

  const availableAccounts = accounts && accounts.length > 0 ? accounts : account ? [account] : [];
  const assets = [
    ...initialAssets,
    ...uploaded.filter((asset) => !initialAssets.some((item) => item.id === asset.id)),
  ];

  useEffect(() => {
    if (!detail) return;
    // 放在 effect 里读：服务端渲染时没有 sessionStorage，首次渲染两边要一致。
    if (sessionStorage.getItem(JUST_SAVED_FLAG) === detail.id) {
      sessionStorage.removeItem(JUST_SAVED_FLAG);
      setJustSaved(true);
    }
  }, [detail]);

  return (
    <>
      <EditorForm
        key={
          detail
            ? `${detail.id}:${detail.updatedAt.getTime()}:${detail.currentVersion?.revision ?? 0}`
            : "new"
        }
        detail={detail}
        assets={assets}
        account={account}
        accounts={availableAccounts}
        tasks={tasks}
        canConfirmPublish={canConfirmPublish}
        isAdmin={isAdmin}
        catalog={catalog}
        canRequest={canRequest}
        pollLimitMs={pollLimitMs}
        candidateJob={candidateJob}
        adviceJob={adviceJob}
        binding={binding}
        masterLink={masterLink}
        platforms={platforms}
        promotionConfig={promotionConfig}
        justSaved={justSaved}
        onSaved={() => setJustSaved(true)}
        onEdited={() => setJustSaved(false)}
        onUploaded={(asset) => setUploaded((current) => [...current, asset])}
        onRequestConfirm={(request) => {
          setFailure(null);
          setConfirmRequest(request);
        }}
        failure={failure}
        onFailureHandled={() => setFailure(null)}
      />
      {confirmRequest && (
        <ConfirmPublishDialog
          open
          onOpenChange={(next) => {
            if (next) return;
            setConfirmRequest(null);
            // 任务建好之后版本已经锁定：关掉弹窗时重新读取，页面上的版本和任务随之更新。
            if (confirmCreated) {
              setConfirmCreated(false);
              setJustSaved(false);
              router.refresh();
            }
          }}
          content={confirmRequest}
          targets={confirmRequest.targets}
          promotion={confirmRequest.promotion}
          factLabel={catalog ? `v${catalog.factVersion.versionNo}` : null}
          onFailed={(info) => {
            setFailure(info);
            setConfirmRequest(null);
          }}
          onCreated={() => setConfirmCreated(true)}
        />
      )}
    </>
  );
}

interface EditorFormProps extends ContentEditorProps {
  justSaved: boolean;
  onSaved: () => void;
  onEdited: () => void;
  onUploaded: (asset: AssetView) => void;
  onRequestConfirm: (request: PendingConfirm) => void;
  failure: ConfirmFailure | null;
  onFailureHandled: () => void;
}

function EditorForm({
  detail,
  assets,
  account,
  accounts = [],
  tasks,
  canConfirmPublish,
  isAdmin = false,
  catalog,
  canRequest,
  pollLimitMs,
  candidateJob,
  adviceJob = null,
  binding,
  masterLink = null,
  platforms = [],
  promotionConfig,
  justSaved,
  onSaved,
  onEdited,
  onUploaded,
  onRequestConfirm,
  failure,
  onFailureHandled,
}: EditorFormProps) {
  const router = useRouter();
  const version = detail?.currentVersion ?? null;
  const sourceType = detail?.sourceType ?? "manual";
  const effectiveAccounts = accounts.length > 0 ? accounts : account ? [account] : [];
  const primaryAccount = effectiveAccounts[0] ?? null;

  const [ideaOpen, setIdeaOpen] = useState(false);
  const [externalCandidateJob, setExternalCandidateJob] = useState<Job | null>(null);
  const [topic, setTopic] = useState(version?.topic ?? "");
  const [title, setTitle] = useState(version?.title ?? "");
  const [body, setBody] = useState(version?.body ?? "");
  const [hashtags, setHashtags] = useState((version?.hashtags ?? []).join(" "));
  const [assetIds, setAssetIds] = useState((version?.assets ?? []).map((asset) => asset.id));
  const [videoScript, setVideoScript] = useState<VideoScript | null>(version?.videoScript ?? null);
  const [pending, setPending] = useState(false);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [snapshotVersion, setSnapshotVersion] = useState<{ id: string; versionNo: number } | null>(null);
  const [targets, setTargets] = useState<PublishTargetDraft[]>(() =>
    primaryAccount
      ? [
          {
            key: "target-primary",
            accountId: primaryAccount.id,
            placement: defaultPlacementForPlatform(primaryAccount.platform),
            publishMode: "manual",
            trafficType: "organic",
            scheduleType: "now",
            localDate: "",
            localTime: "",
            ambiguity: null,
          },
        ]
      : [],
  );
  const [timeErrorVisible, setTimeErrorVisible] = useState(false);
  // 新建稿件时的幂等键：同一次填写里重试都用它，不会重复建稿。
  const requestId = useRef(generateUuid());
  const settingsRef = useRef<HTMLDivElement>(null);
  const timeInputRef = useRef<HTMLInputElement>(null);
  const tasksPanelRef = useRef<HTMLDivElement>(null);
  const [promotionDialog, setPromotionDialog] = useState<
    "bind" | "config" | "derived" | "preview" | "platforms" | null
  >(null);
  const [unbinding, setUnbinding] = useState(false);
  // 改回普通内容也是一份创建类请求：稿件不变时重试沿用同一个幂等键。
  const unbindRequestKey = useRequestKey();

  const derivedUrlByPlatform = useMemo(() => {
    const map: Record<string, string> = {};
    for (const item of masterLink?.derivedLinks ?? []) {
      map[item.sourceCode.toLowerCase()] = item.derivedUrl;
    }
    return map;
  }, [masterLink]);

  async function copyShortLink(label: string, text: string) {
    await copyTextToClipboard(text);
    toast.success(label);
  }

  // 服务端把确认打回来时，把视线带回发布设置；是时间的问题就把光标放回输入框。
  useEffect(() => {
    if (!failure) return;
    settingsRef.current?.scrollIntoView({ behavior: "smooth", block: "center" });
    if (failure.ambiguous) timeInputRef.current?.focus();
  }, [failure]);

  const scriptChanged = JSON.stringify(videoScript) !== JSON.stringify(version?.videoScript ?? null);
  const dirty =
    detail === null ||
    topic !== (version?.topic ?? "") ||
    title !== (version?.title ?? "") ||
    body !== (version?.body ?? "") ||
    hashtags !== (version?.hashtags ?? []).join(" ") ||
    assetIds.join() !== (version?.assets ?? []).map((asset) => asset.id).join() ||
    scriptChanged;

  const subtitle = !detail
    ? "人工稿 · 未保存"
    : `${SOURCE_TYPE_LABELS[sourceType]}稿 · ${detail.code} / v${version?.versionNo ?? 0}${
        dirty
          ? " · 修改未保存"
          : justSaved
            ? version?.status === "pending_confirmation"
              ? " · 已保存，待确认"
              : " · 已保存"
            : ""
      }`;

  const purposeText = binding
    ? `发布目的：App 推广 · ${masterLink ? `${masterLink.promotionCode} (v${masterLink.activeVersion.versionNo})` : `${PROMOTION_ENTRY_LABELS[binding.entryType]} ${binding.entryCode}`} · ${PROMOTION_MODE_LABELS[binding.mode]}`
    : "发布目的：普通内容 · 按原流程确认发布";

  const selectedAssets = assetIds
    .map((id) => assets.find((asset) => asset.id === id))
    .filter((asset): asset is AssetView => asset !== undefined);
  const locked = version !== null && version.status !== "draft";

  // 正在办理、执行中，或者开始后被暂停的任务结果未定：要先对账，不能再确认。
  const openTasksBlocked =
    tasks.some((task) => ["reconciling", "executing"].includes(task.status)) ||
    tasks.some((task) => task.status === "paused" && task.startedAt !== null);
  const confirmBlockedReason =
    !detail || !version
      ? "请先保存草稿后再确认发布"
      : dirty
        ? "有未保存的修改，请先保存草稿"
        : !canConfirmPublish
          ? "你的账号没有发帖资格，不能确认发布"
          : effectiveAccounts.length === 0 || targets.length === 0
            ? "尚未配置发布账号"
            : selectedAssets.length === 0
              ? "请至少选择一张授权图片或一段已有视频"
              : body.trim().length === 0
                ? "请先填写英文正文"
                : openTasksBlocked
                  ? "有正在办理或结果未明的任务，请先对账"
                  : null;

  // 采用新草稿会另起一个版本：有未保存的修改时先保存，免得丢掉刚改的内容。
  const ideaBlockedReason = dirty
    ? "有未保存的修改，先保存"
    : !canRequest
      ? "你的账号不能发起 AI 生成"
      : null;

  async function save() {
    if (pending) return;
    if (detail && !dirty) {
      toast.info("没有需要保存的修改");
      return;
    }
    setPending(true);
    const fields = {
      topic: topic.trim(),
      title: title.trim(),
      body,
      hashtags: hashtags.split(/\s+/).filter((tag) => tag.length > 0),
      assetIds,
      contentFormat: videoScript ? ("short_video" as const) : ("image_post" as const),
      videoScript,
    };
    try {
      if (!detail || !version) {
        const created = await api<{ id: string }>("/api/v1/contents", {
          method: "POST",
          body: JSON.stringify({ requestId: requestId.current, ...fields }),
        });
        sessionStorage.setItem(JUST_SAVED_FLAG, created.id);
        window.location.assign(`/contents/${created.id}`);
        return;
      }
      await api("/api/v1/contents", {
        method: "POST",
        body: JSON.stringify({
          contentId: detail.id,
          baseVersionId: version.id,
          baseRevision: version.revision,
          ...fields,
        }),
      });
      onSaved();
      // 重新读取服务端数据；key 变化后表单会以最新版本重新挂载。
      router.refresh();
    } catch (error) {
      toast.error(errorMessage(error));
    } finally {
      setPending(false);
    }
  }

  /** 发布目的（交互原型 274-360）：普通内容按原流程确认发布；App 推广先绑定入口，确认发布时锁定到任务上。 */
  function choosePurpose(entryType: PromotionEntryType | "none") {
    if (entryType === "none") {
      void unbind();
      return;
    }
    // 推广入口绑在已保存的稿件上：还没保存的先保存。
    if (!detail || !version) {
      toast.info("先保存草稿，再选择 App 推广");
      return;
    }
    setPromotionDialog("bind");
  }

  async function unbind() {
    if (!detail || !binding || unbinding) return;
    setUnbinding(true);
    const body = { contentId: detail.id, entryType: "none" as const };
    try {
      await api("/api/v1/promotion/bindings", {
        method: "POST",
        body: JSON.stringify({ requestId: unbindRequestKey(body), ...body }),
      });
      toast.success("已改为普通内容，按原流程确认发布");
      // 重新读取服务端数据：底部操作栏和右侧的发布目的跟着更新。
      router.refresh();
    } catch (error) {
      toast.error(errorMessage(error));
    } finally {
      setUnbinding(false);
    }
  }

  function requestConfirm() {
    if (!detail || !version) return;
    const resolvedTargets: ResolvedConfirmTarget[] = [];
    for (const target of targets) {
      const targetAcc = effectiveAccounts.find((a) => a.id === target.accountId) ?? primaryAccount;
      if (!targetAcc) continue;
      if (target.scheduleType === "at") {
        const res = resolveTargetSchedule(target);
        const ready = res.kind === "unique" || (res.kind === "ambiguous" && target.ambiguity !== null);
        if (!ready) {
          setTimeErrorVisible(true);
          settingsRef.current?.scrollIntoView({ behavior: "smooth", block: "center" });
          timeInputRef.current?.focus();
          return;
        }
        const chosen =
          res.kind === "unique"
            ? res.utc
            : res.kind === "ambiguous"
              ? target.ambiguity === "earlier"
                ? res.earlier
                : res.later
              : null;
        resolvedTargets.push({
          account: targetAcc,
          placement: target.placement,
          storySemiAuto: target.placement === "story",
          publishMode: target.placement === "story" ? "manual" : target.publishMode,
          trafficType: target.trafficType,
          schedule: {
            type: "at",
            localDate: res.localDate ?? target.localDate,
            localTime: res.localTime ?? target.localTime,
            ambiguity: res.kind === "ambiguous" ? target.ambiguity : null,
            utc: chosen,
          },
          derivedUrl: derivedUrlByPlatform[targetAcc.platform.toLowerCase()] ?? null,
        });
      } else {
        resolvedTargets.push({
          account: targetAcc,
          placement: target.placement,
          storySemiAuto: target.placement === "story",
          publishMode: target.placement === "story" ? "manual" : target.publishMode,
          trafficType: target.trafficType,
          schedule: { type: "now" },
          derivedUrl: derivedUrlByPlatform[targetAcc.platform.toLowerCase()] ?? null,
        });
      }
    }
    if (resolvedTargets.length === 0) return;

    // 单目标重复确认且同账号+版位已有未开始任务时，直接跳往原任务页提示（交互原型 MVP.repeat）
    if (resolvedTargets.length === 1 && resolvedTargets[0]) {
      const single = resolvedTargets[0];
      const existing = tasks.find(
        (task) =>
          task.versionId === version.id &&
          task.account.id === single.account.id &&
          task.placement === single.placement &&
          (["pending", "pending_manual"].includes(task.status) ||
            (task.status === "paused" && task.startedAt === null)),
      );
      if (existing) {
        noteTaskHint(existing.id, "repeat");
        router.push(taskHref(existing.id));
        return;
      }
    }

    onRequestConfirm({
      code: detail.code,
      sourceType,
      version,
      targets: resolvedTargets,
      promotion: binding
        ? {
            entryType: binding.entryType,
            entryCode: binding.entryCode,
            mode: binding.mode,
            integrationStatus: binding.config.integrationStatus,
            masterCode: masterLink?.promotionCode ?? null,
            configVersion: masterLink?.activeVersion.versionNo ?? null,
            verificationStatus: masterLink?.verificationStatus ?? null,
          }
        : null,
    });
  }

  const siteUrl =
    catalog?.knowledge.find((item) => item.kind === "site" && item.url)?.url ??
    catalog?.factVersion.sourceUrl;

  return (
    // 底部留出固定操作栏的高度，页面末尾的内容不会被它挡住。
    <div className="flex flex-col gap-5 pb-24">
      <PageHeader title={detail ? "内容编辑 / 详情" : "人工创建"} description={subtitle}>
        <Button variant="outline" render={<Link href="/" />} nativeButton={false}>
          返回内容列表
        </Button>
      </PageHeader>

      <div className="grid items-start gap-5 lg:grid-cols-[minmax(0,1fr)_308px]">
        <div className="flex min-w-0 flex-col gap-5">
          <Panel title="稿件内容">
            <div className="flex flex-col gap-4">
              <div className="flex flex-col gap-2">
                <Label htmlFor="topic">创作主题</Label>
                <Input
                  id="topic"
                  value={topic}
                  maxLength={LIMITS.topic}
                  onChange={(event) => {
                    onEdited();
                    setTopic(event.target.value);
                  }}
                />
              </div>
              {/* 按想法生成的稿件带着它依据的想法（交互原型 P0 · 按想法生成的可编辑草稿）。 */}
              {detail?.creativeIdea ? (
                <div className="flex items-center justify-between gap-3 rounded-lg border border-[#D5E0EE] bg-[#EFF6FF] px-4 py-2">
                  <p className="min-w-0 text-[13px] break-words text-[#19283A]">
                    <span className="sr-only">创作想法：</span>
                    {detail.creativeIdea}
                  </p>
                  <span className="shrink-0" title={ideaBlockedReason ?? "修改想法"}>
                    {/* 不能修改时按钮是灰的，原因写在悬停提示里。 */}
                    <Button
                      variant="outline"
                      className="border-[#D5E0EE] font-bold text-[#165BD5]"
                      disabled={ideaBlockedReason !== null}
                      onClick={() => setIdeaOpen(true)}
                    >
                      修改想法
                    </Button>
                  </span>
                </div>
              ) : null}
              <div className="flex flex-col gap-2">
                <Label htmlFor="title">英文标题</Label>
                <Input
                  id="title"
                  value={title}
                  maxLength={LIMITS.title}
                  onChange={(event) => {
                    onEdited();
                    setTitle(event.target.value);
                  }}
                />
              </div>
              <div className="flex flex-col gap-2">
                <div className="flex items-center justify-between">
                  <Label htmlFor="body">英文正文</Label>
                  <span className="text-xs text-muted-foreground tabular-nums">
                    {body.length} / {LIMITS.body}
                  </span>
                </div>
                <Textarea
                  id="body"
                  value={body}
                  rows={4}
                  maxLength={LIMITS.body}
                  placeholder="Write the caption in English…"
                  onChange={(event) => {
                    onEdited();
                    setBody(event.target.value);
                  }}
                />
              </div>
              <div className="flex flex-col gap-2">
                <Label htmlFor="hashtags">话题标签（用空格分隔，可选）</Label>
                <Input
                  id="hashtags"
                  value={hashtags}
                  onChange={(event) => {
                    onEdited();
                    setHashtags(event.target.value);
                  }}
                  placeholder="#AIGUTTA #WearablePendant"
                />
              </div>

              {selectedAssets.length === 0 ? (
                <p className="rounded-r-md border-l-[3px] border-[#1668DC] bg-[#E9F2FF] px-4 py-3 text-sm">
                  当前未选择授权图片或已有视频
                </p>
              ) : (
                <ul className="flex flex-col gap-3">
                  {selectedAssets.map((asset) => {
                    const isVideo = asset.kind === "video" || isVideoMimeType(asset.mimeType);
                    return (
                      <li key={asset.id} className="flex flex-wrap items-center gap-4">
                        {isVideo ? (
                          // biome-ignore lint/a11y/useMediaCaption: 授权成片视频预览
                          <video
                            src={asset.url}
                            controls
                            preload="metadata"
                            className="h-24 w-40 shrink-0 rounded-lg border bg-black object-cover"
                          />
                        ) : (
                          // biome-ignore lint/performance/noImgElement: 素材图来自本站，尺寸不固定
                          <img
                            src={asset.url}
                            alt=""
                            className="size-24 shrink-0 rounded-lg border bg-[#E9F2FF] object-cover"
                          />
                        )}
                        <span className="min-w-0">
                          <span className="flex items-center gap-1.5 text-sm text-foreground">
                            {isVideo ? (
                              <span className="rounded bg-[#EAF2FF] px-1.5 py-0.5 text-[11px] font-medium text-[#1157A3]">
                                视频
                              </span>
                            ) : null}
                            <span className="max-w-[420px] truncate">{asset.licenseSource}</span>
                          </span>
                          <span className="block text-[13px] text-muted-foreground">
                            {licenseLabel(asset)}
                          </span>
                        </span>
                      </li>
                    );
                  })}
                </ul>
              )}

              <div className="flex flex-wrap items-center gap-3">
                <Button variant="outline" onClick={() => setPickerOpen(true)}>
                  选择或上传授权图片 / 视频
                </Button>
              </div>
              {locked && dirty ? (
                <p className="text-sm text-muted-foreground">
                  当前版本已锁定：保存会生成新版本，旧版本上还没开始的发布任务会暂停。
                </p>
              ) : null}
            </div>
          </Panel>

          <VideoStoryboardPanel
            detail={detail}
            versionId={version?.id ?? null}
            title={title}
            body={body}
            videoScript={videoScript}
            onChangeScript={(next) => {
              onEdited();
              setVideoScript(next);
            }}
            assets={assets}
            selectedAssetIds={assetIds}
            dirty={dirty}
            onSynthesized={(videoAsset) => {
              onUploaded(videoAsset);
            }}
          />

          {detail && (
            <div ref={tasksPanelRef}>
              <Panel title="版本与发布证据">
                <DataTable head={["版本", "标题", "确认", "操作"]}>
                  {detail.versions.map((item) => (
                    <tr key={item.id}>
                      <td className={cellClassName("w-16")}>v{item.versionNo}</td>
                      <td className={cellClassName("max-w-[420px] truncate")}>
                        {item.title || "（无标题）"}
                      </td>
                      <td className={cellClassName()}>{versionPill(item.status, sourceType)}</td>
                      <td className={cellClassName()}>
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() => setSnapshotVersion({ id: item.id, versionNo: item.versionNo })}
                        >
                          查看快照
                        </Button>
                      </td>
                    </tr>
                  ))}
                </DataTable>
                <DataTable
                  className="mt-5"
                  head={["任务", "目标平台 / 版位", "锁定版本", "状态 / 审批", "操作"]}
                  empty={tasks.length === 0 ? "暂无发布任务" : undefined}
                >
                  {tasks.map((task) => (
                    <tr key={task.id}>
                      <td className={cellClassName("w-24 whitespace-nowrap")}>{task.code}</td>
                      <td className={cellClassName("whitespace-nowrap text-xs")}>
                        {task.account.displayName} · {PUBLISH_PLACEMENT_LABELS[task.placement]}
                      </td>
                      <td className={cellClassName("w-28 whitespace-nowrap")}>
                        v{task.versionNo} · {PUBLISH_MODE_LABELS[task.publishMode]}
                      </td>
                      <td className={cellClassName("whitespace-nowrap")}>
                        <span className="inline-flex flex-wrap items-center gap-1.5">
                          {taskPill(task.status)}
                          {task.approvalStatus !== "approved" ? (
                            <StatusPill tone={task.approvalStatus === "rejected" ? "danger" : "info"}>
                              {APPROVAL_STATUS_LABELS[task.approvalStatus]}
                            </StatusPill>
                          ) : null}
                        </span>
                      </td>
                      <td className={cellClassName()}>
                        <span className="flex items-center gap-3">
                          <Button
                            variant="outline"
                            size="sm"
                            render={<Link href={taskHref(task.id)} />}
                            nativeButton={false}
                          >
                            回查任务
                          </Button>
                          {task.receipt?.postUrl && /^https?:\/\//.test(task.receipt.postUrl) ? (
                            <a
                              href={task.receipt.postUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="text-[#095DC2] hover:underline"
                            >
                              原帖 ↗
                            </a>
                          ) : null}
                        </span>
                      </td>
                    </tr>
                  ))}
                </DataTable>
              </Panel>
            </div>
          )}
        </div>

        <div className="flex min-w-0 flex-col gap-5">
          <HydrogenAssistantPanel
            detail={detail}
            selectedAssetIds={assetIds}
            targetPlacement={targets[0]?.placement}
            canRequest={canRequest}
            dirty={dirty}
            pollLimitMs={pollLimitMs}
            initialAdviceJob={adviceJob}
            onOpenIdeaDialog={() => setIdeaOpen(true)}
            onCandidateCreated={(createdJob) => setExternalCandidateJob(createdJob)}
          />

          <Panel title="预置产品资料">
            {catalog ? (
              <>
                <p className="text-sm">
                  <strong className="font-bold">{catalog.product.name}</strong>
                  <span> · </span>
                  <span>
                    {catalog.product.market} / {catalog.product.language}
                  </span>
                </p>
                <dl className="mt-2 flex flex-col gap-1.5 text-sm">
                  <div>
                    <dt className="inline">产品事实版本</dt>{" "}
                    <dd className="inline">v{catalog.factVersion.versionNo}</dd>
                  </div>
                  <div>
                    <dt className="inline">关键词</dt>{" "}
                    <dd className="inline">{catalog.keywords.map((item) => item.text).join("、") || "—"}</dd>
                  </div>
                  {catalog.factVersion.sourceNote ? (
                    <div>
                      <dt className="inline">来源</dt>{" "}
                      <dd className="inline">{catalog.factVersion.sourceNote}</dd>
                    </div>
                  ) : null}
                  {siteUrl ? (
                    <div>
                      {/^https?:\/\//.test(siteUrl) ? (
                        <a
                          href={siteUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="text-[#095DC2] hover:underline"
                        >
                          预置官网 ↗
                        </a>
                      ) : null}
                    </div>
                  ) : null}
                </dl>
                <p className="mt-2 text-sm text-muted-foreground">预置产品资料由受控后台维护。</p>
                {version && (version.factRefs.length > 0 || version.toVerify.length > 0) ? (
                  <div className="mt-4 flex flex-col gap-3 border-t border-border pt-4 text-sm">
                    {version.factRefs.length > 0 ? (
                      <div>
                        <p className="font-medium">本稿引用的产品事实</p>
                        <ul className="mt-1 flex flex-col gap-1 text-muted-foreground">
                          {version.factRefs.map((ref) => (
                            <li key={`${ref.fact}｜${ref.usedAs ?? ""}`}>
                              · {ref.fact}
                              {ref.usedAs ? `（用于：${ref.usedAs}）` : ""}
                            </li>
                          ))}
                        </ul>
                      </div>
                    ) : null}
                    {version.toVerify.length > 0 ? (
                      <div>
                        <p className="font-medium">需要核验</p>
                        <ul className="mt-1 flex flex-col gap-1 text-muted-foreground">
                          {[...new Set(version.toVerify)].map((item) => (
                            <li key={item}>· {item}</li>
                          ))}
                        </ul>
                      </div>
                    ) : null}
                  </div>
                ) : null}
              </>
            ) : (
              <p className="text-sm text-muted-foreground">还没有配置生效的产品资料。</p>
            )}
          </Panel>

          {canConfirmPublish && effectiveAccounts.length > 0 ? (
            <div className="flex flex-col gap-4" ref={settingsRef}>
              <PublishSettings
                accounts={effectiveAccounts}
                targets={targets}
                onTargetsChange={(next) => {
                  setTargets(next);
                  setTimeErrorVisible(false);
                  onFailureHandled();
                }}
                derivedUrlByPlatform={derivedUrlByPlatform}
                timeErrorVisible={timeErrorVisible || failure?.ambiguous === true}
                firstDateInputRef={timeInputRef}
              />
              {failure && !failure.ambiguous ? (
                <Notice tone="danger" className="shadow-sm">
                  <strong className="font-bold">校验反馈</strong>
                  <p>{failure.message}</p>
                </Notice>
              ) : null}
            </div>
          ) : null}

          {/* 发布目的与全平台专属推广地址（交互原型 274-360 / 386-2 / 452-9）。 */}
          <div className="flex flex-col gap-2.5 rounded-lg border border-border bg-card p-4">
            <div className="flex items-center justify-between gap-2">
              <p className="text-sm font-bold">P0 · 发布目的与智能推广短链</p>
              {isAdmin ? (
                <div className="flex items-center gap-2.5 text-xs">
                  <button
                    type="button"
                    className="text-[#095DC2] hover:underline"
                    onClick={() => setPromotionDialog("config")}
                  >
                    推广配置
                  </button>
                  <button
                    type="button"
                    className="text-[#095DC2] hover:underline"
                    onClick={() => setPromotionDialog("platforms")}
                  >
                    平台字典
                  </button>
                </div>
              ) : null}
            </div>
            <div className="grid grid-cols-2 gap-2">
              <span title={unbinding ? "正在改回普通内容" : "按原流程确认发布"}>
                <Button
                  variant={binding ? "outline" : "default"}
                  className="w-full"
                  aria-pressed={!binding}
                  disabled={unbinding}
                  onClick={() => choosePurpose("none")}
                >
                  普通内容
                </Button>
              </span>
              <span title={!detail || !version ? "先保存草稿，再选择 App 推广" : "绑定双店与生成主链接"}>
                <Button
                  variant={binding ? "default" : "outline"}
                  className="w-full"
                  aria-pressed={binding !== null}
                  disabled={unbinding}
                  onClick={() => choosePurpose(binding?.entryType ?? "post")}
                >
                  App 推广
                </Button>
              </span>
            </div>
            {binding ? (
              <div className="flex flex-col gap-2.5 rounded-md bg-[#F2F7FF] p-3 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-1.5">
                  <p className="font-bold text-[#17233D]">
                    {masterLink
                      ? `${masterLink.promotionCode} · 配置 v${masterLink.activeVersion.versionNo}`
                      : `${PROMOTION_ENTRY_LABELS[binding.entryType]} ${binding.entryCode}`}
                  </p>
                  {masterLink ? (
                    <StatusPill tone={masterLink.verificationStatus === "verified" ? "success" : "danger"}>
                      {masterLink.verificationStatus === "verified" ? "试跳已核验" : "待双端试跳核验"}
                    </StatusPill>
                  ) : null}
                </div>
                <p className="text-[11px] text-muted-foreground">
                  追踪编号：{masterLink?.trackingId ?? binding.entryCode} ·{" "}
                  {PROMOTION_MODE_LABELS[binding.mode]}
                </p>
                {masterLink ? (
                  <>
                    <div className="flex flex-col gap-1.5 rounded border border-[#DBE7F8] bg-white p-2">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-medium text-[#1D406B]">
                          各平台专属短链（{masterLink.derivedLinks.length}）
                        </span>
                        <button
                          type="button"
                          className="text-[11px] font-medium text-[#095DC2] hover:underline"
                          onClick={() => {
                            const lines = masterLink.derivedLinks
                              .map((d) => `${d.displayName}：${d.derivedUrl}`)
                              .join("\n");
                            void copyShortLink(
                              `已复制全部 ${masterLink.derivedLinks.length} 个平台专属短链`,
                              lines,
                            );
                          }}
                        >
                          复制全部
                        </button>
                      </div>
                      <ul className="flex max-h-44 flex-col gap-1 overflow-y-auto pr-0.5">
                        {masterLink.derivedLinks.map((item) => (
                          <li
                            key={item.sourceCode}
                            className="flex items-center justify-between gap-1.5 rounded bg-[#F7FAFF] px-2 py-1"
                          >
                            <div className="min-w-0">
                              <span className="block text-[11px] font-medium text-[#17233D]">
                                {item.displayName}
                              </span>
                              <code className="block truncate font-mono text-[10px] text-[#0F3D7A]">
                                {item.derivedUrl}
                              </code>
                            </div>
                            <button
                              type="button"
                              onClick={() =>
                                void copyShortLink(`已复制 ${item.displayName} 专属推广短链`, item.derivedUrl)
                              }
                              className="shrink-0 rounded border border-[#C8DAF0] bg-white px-2 py-0.5 text-[11px] font-medium text-[#1157A3] hover:bg-[#EAF2FF]"
                            >
                              复制
                            </button>
                          </li>
                        ))}
                      </ul>
                    </div>

                    <div className="flex flex-wrap gap-1.5">
                      <Button
                        size="sm"
                        variant={masterLink.verificationStatus === "verified" ? "outline" : "default"}
                        onClick={() => setPromotionDialog("preview")}
                      >
                        {masterLink.verificationStatus === "verified" ? "双端试跳预览" : "去试跳并核验"}
                      </Button>
                      <Button size="sm" variant="outline" onClick={() => setPromotionDialog("bind")}>
                        双店配置
                      </Button>
                      <Button size="sm" variant="outline" onClick={() => setPromotionDialog("derived")}>
                        展开详情
                      </Button>
                    </div>
                  </>
                ) : (
                  <p className="text-muted-foreground">
                    确认发布时锁定到任务上；已发布的任务不受之后修改的影响。
                  </p>
                )}
              </div>
            ) : null}
          </div>
        </div>
      </div>

      {/* 底部操作栏（交互原型 274-360“编辑器操作”）：左边写明发布目的，右边直观写出未就绪原因与一键处理动作。 */}
      <div className="fixed inset-x-0 bottom-0 z-30 border-t border-[#DCE4EF] bg-white shadow-[0_-6px_16px_rgba(23,35,61,0.08)] md:left-[215px]">
        <div className="flex min-h-[65px] flex-wrap items-center justify-between gap-3 px-4 py-2 md:px-7">
          <p className="text-[13px] text-[#1A2940]">{purposeText}</p>
          <div className="flex flex-wrap items-center gap-3">
            {confirmBlockedReason ? (
              <div className="flex items-center gap-2 rounded-md border border-[#F0D5C8] bg-[#FFF6F2] px-2.5 py-1 text-xs text-[#9A3927]">
                <span>{confirmBlockedReason}</span>
                {!detail || !version || dirty ? (
                  <button
                    type="button"
                    onClick={() => void save()}
                    disabled={pending}
                    className="font-bold text-[#095DC2] hover:underline"
                  >
                    立即保存
                  </button>
                ) : selectedAssets.length === 0 ? (
                  <button
                    type="button"
                    onClick={() => setPickerOpen(true)}
                    className="font-bold text-[#095DC2] hover:underline"
                  >
                    去选素材
                  </button>
                ) : openTasksBlocked ? (
                  <button
                    type="button"
                    onClick={() => tasksPanelRef.current?.scrollIntoView({ behavior: "smooth" })}
                    className="font-bold text-[#095DC2] hover:underline"
                  >
                    查看任务
                  </button>
                ) : null}
              </div>
            ) : null}
            <Button
              variant="link"
              className="text-[#1677FF] hover:no-underline disabled:text-muted-foreground"
              onClick={save}
              disabled={pending}
            >
              {pending ? "保存中…" : "保存草稿"}
            </Button>
            <Button
              onClick={requestConfirm}
              disabled={confirmBlockedReason !== null}
              className="min-w-[128px] disabled:bg-[#F1F3F8] disabled:text-[#64758B] disabled:opacity-100"
            >
              {targets.length > 1 ? `确认发布（${targets.length} 个目标）` : "确认发布"}
            </Button>
          </div>
        </div>
      </div>

      {detail ? (
        <CreativeIdeaDialogs
          detail={detail}
          open={ideaOpen}
          onOpenChange={setIdeaOpen}
          pollLimitMs={pollLimitMs}
          candidateJob={candidateJob}
          externalCandidateJob={externalCandidateJob}
          onExternalJobConsumed={() => setExternalCandidateJob(null)}
        />
      ) : null}
      <AssetPickerDialog
        open={pickerOpen}
        onOpenChange={setPickerOpen}
        assets={assets}
        selectedIds={assetIds}
        onApply={(ids) => {
          onEdited();
          setAssetIds(ids);
        }}
        onUploaded={onUploaded}
      />
      {promotionDialog === "bind" && detail ? (
        <PromotionBindDialog
          onOpenChange={(next) => {
            if (!next) setPromotionDialog(null);
          }}
          contentId={detail.id}
          binding={binding}
          masterLink={masterLink}
          config={promotionConfig}
          onBound={() => router.refresh()}
          onShowConfig={() => setPromotionDialog("config")}
          onShowDerived={() => setPromotionDialog("derived")}
        />
      ) : null}
      {promotionDialog === "derived" && masterLink ? (
        <DerivedLinksDialog
          onOpenChange={(next) => {
            if (!next) setPromotionDialog(null);
          }}
          masterLink={masterLink}
          isAdmin={isAdmin}
          onOpenBind={() => setPromotionDialog("bind")}
          onOpenPreview={() => setPromotionDialog("preview")}
          onOpenPlatforms={() => setPromotionDialog("platforms")}
        />
      ) : null}
      {promotionDialog === "preview" && masterLink ? (
        <DevicePreviewDialog
          onOpenChange={(next) => {
            if (!next) setPromotionDialog(null);
          }}
          masterLink={masterLink}
          platforms={platforms}
          canVerify={canConfirmPublish}
          onVerified={() => router.refresh()}
          onBack={() => setPromotionDialog("derived")}
        />
      ) : null}
      {promotionDialog === "platforms" ? (
        <PlatformDictionaryDialog
          onOpenChange={(next) => {
            if (!next) setPromotionDialog(null);
          }}
          platforms={platforms}
          onChanged={() => router.refresh()}
          onBack={masterLink ? () => setPromotionDialog("derived") : undefined}
        />
      ) : null}
      {promotionDialog === "config" ? (
        <PromotionConfigDialog
          onOpenChange={(next) => {
            if (!next) setPromotionDialog(null);
          }}
          config={promotionConfig}
          entryCode={masterLink?.trackingId ?? binding?.entryCode ?? null}
          isAdmin={isAdmin}
          onSaved={() => router.refresh()}
          onBack={detail ? () => setPromotionDialog("bind") : undefined}
        />
      ) : null}
      <VersionSnapshotDialog
        open={snapshotVersion !== null}
        onOpenChange={(next) => {
          if (!next) setSnapshotVersion(null);
        }}
        contentId={detail?.id ?? ""}
        version={snapshotVersion}
      />
    </div>
  );
}
