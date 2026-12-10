"use client";

// V4.11.6 智能推广链接弹窗组（交互原型 386-2 / 452-9 / 452-10 / 416-45 / 452-11）：
// 1. 双店链接对 → 唯一主链接 → 全平台专属地址绑定与版本升级
// 2. 全平台带 ?src= 专属推广地址清单（禁止无尾缀裸链正式复制分发）
// 3. 双端设备分流与来源识别预览（test=1 排除正式流量）及发前试跳核验留痕
// 4. 管理员推广平台字典（新增自定义平台、改名、停用；已发 source_code 永久保留不复用）

import type { MasterLinkView, PromotionBindingView, PromotionPlatformView } from "@geo-platform/core";
import {
  type AppPromotionConfig,
  DEFAULT_ALLOWED_STORE_HOSTS,
  INTEGRATION_STATUS_LABELS,
  IOS_FALLBACK_MODE_LABELS,
  type IosFallbackMode,
  PROMOTION_ENTRY_LABELS,
  PROMOTION_MODE_LABELS,
  type PromotionEntryType,
  type PromotionMode,
} from "@geo-platform/shared";
import { useState } from "react";
import { toast } from "sonner";
import { AppDialog } from "@/components/app/app-dialog";
import { cellClassName, DataTable } from "@/components/app/data-table";
import { Notice } from "@/components/app/notice";
import { StatusPill } from "@/components/app/status-pill";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { api, errorMessage, type Jsonified } from "@/lib/api-client";
import { useRequestKey } from "@/lib/request-key";

const CARD = "rounded-lg bg-[#F2F7FF] p-4 text-sm leading-[1.55] break-words";

function useOrigin(): string {
  const [origin] = useState(() => (typeof window === "undefined" ? "" : window.location.origin));
  return origin;
}

async function writeClipboard(text: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const helper = document.createElement("textarea");
    helper.value = text;
    document.body.append(helper);
    helper.select();
    document.execCommand("copy");
    helper.remove();
  }
}

function statusText(config: AppPromotionConfig | null): string {
  return config ? INTEGRATION_STATUS_LABELS[config.integrationStatus] : "未配置";
}

interface PromotionBindDialogProps {
  onOpenChange: (open: boolean) => void;
  contentId: string;
  binding: PromotionBindingView | null;
  masterLink: MasterLinkView | null;
  config: AppPromotionConfig | null;
  onBound: () => void;
  onShowConfig: () => void;
  onShowDerived?: () => void;
}

export function PromotionBindDialog({
  onOpenChange,
  contentId,
  binding,
  masterLink,
  config,
  onBound,
  onShowConfig,
  onShowDerived,
}: PromotionBindDialogProps) {
  const [entryType, setEntryType] = useState<PromotionEntryType>(
    masterLink?.entryType ?? binding?.entryType ?? "post",
  );
  const [mode, setMode] = useState<PromotionMode>(binding?.mode ?? "direct");
  const [iosStoreUrl, setIosStoreUrl] = useState(
    masterLink?.activeVersion.iosStoreUrl ?? binding?.config.iosStoreUrl ?? config?.iosStoreUrl ?? "",
  );
  const [androidStoreUrl, setAndroidStoreUrl] = useState(
    masterLink?.activeVersion.androidStoreUrl ??
      binding?.config.androidStoreUrl ??
      config?.androidStoreUrl ??
      "",
  );
  const [iosFallbackMode, setIosFallbackMode] = useState<IosFallbackMode>(
    masterLink?.activeVersion.iosFallbackMode ?? config?.iosFallbackMode ?? "campaign",
  );
  const [reason, setReason] = useState("更新双店官方推广目标");
  const [checkedTargets, setCheckedTargets] = useState(Boolean(binding || masterLink));
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const requestKey = useRequestKey();

  const sameScopeExisting = masterLink !== null && masterLink.entryType === entryType;
  const targetsChanged =
    sameScopeExisting &&
    ((masterLink.activeVersion.iosStoreUrl ?? "") !== iosStoreUrl.trim() ||
      (masterLink.activeVersion.androidStoreUrl ?? "") !== androidStoreUrl.trim() ||
      masterLink.activeVersion.iosFallbackMode !== iosFallbackMode);

  async function save() {
    if (pending) return;
    if (!checkedTargets) {
      setError("请先勾选确认已核对双店 App、包名、HTTPS 官方商店域名与活动参数");
      return;
    }
    setPending(true);
    setError(null);

    try {
      if (sameScopeExisting && targetsChanged) {
        const updatePayload = {
          iosStoreUrl: iosStoreUrl.trim(),
          androidStoreUrl: androidStoreUrl.trim(),
          iosFallbackMode,
          reason: reason.trim() || "更新双店官方推广目标",
        };
        const updated = await api<Jsonified<MasterLinkView>>(
          `/api/v1/promotion/master-links/${masterLink.id}/targets`,
          {
            method: "PUT",
            body: JSON.stringify({
              requestId: requestKey({ masterLinkId: masterLink.id, ...updatePayload }),
              ...updatePayload,
            }),
          },
        );
        if (binding?.mode !== mode) {
          const bindPayload = {
            contentId,
            entryType,
            mode,
            iosStoreUrl: iosStoreUrl.trim(),
            androidStoreUrl: androidStoreUrl.trim(),
            iosFallbackMode,
          };
          await api("/api/v1/promotion/bindings", {
            method: "POST",
            body: JSON.stringify({ requestId: requestKey(bindPayload), ...bindPayload }),
          });
        }
        toast.success(
          `主链接 ${updated.promotionCode} 已升级到配置 v${updated.activeVersion.versionNo}，保留原短链地址与历史回执`,
        );
      } else {
        const ensurePayload = {
          contentId,
          entryType,
          mode,
          iosStoreUrl: iosStoreUrl.trim(),
          androidStoreUrl: androidStoreUrl.trim(),
          iosFallbackMode,
        };
        const ensured = await api<Jsonified<MasterLinkView>>("/api/v1/promotion/master-links", {
          method: "POST",
          body: JSON.stringify({
            requestId: requestKey(ensurePayload),
            ...ensurePayload,
          }),
        });
        toast.success(
          `已绑定并复用唯一主链接 ${ensured.promotionCode}（${ensured.derivedLinks.length} 个平台专属地址已就绪）`,
        );
      }
      onOpenChange(false);
      onBound();
      onShowDerived?.();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setPending(false);
    }
  }

  return (
    <AppDialog
      open
      onOpenChange={(next) => {
        if (!pending) onOpenChange(next);
      }}
      size="lg"
      className="sm:max-w-[900px]"
      titleClassName="text-[22px]"
      title="双店链接对 → 一个主链接 → 全平台专属地址"
      description="同一项目 / App / 活动 / 稳定内容唯一一个自研主链接；普通改稿、多平台分发与新增自定义平台自动复用，目标变更单独升配置版本。"
      footerLeft={
        <Button variant="outline" onClick={onShowConfig} disabled={pending}>
          App 推广与落地页配置
        </Button>
      }
      footer={
        <>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={pending}>
            取消
          </Button>
          <Button onClick={save} disabled={pending || !config}>
            {pending
              ? "处理中…"
              : sameScopeExisting && targetsChanged
                ? "保存新配置版本并复用主链接"
                : sameScopeExisting
                  ? "保存并查看全平台地址"
                  : "生成 / 复用主链接"}
          </Button>
        </>
      }
    >
      {!config ? (
        <Notice tone="warning">
          尚未初始化 App 推广基础配置，暂时不能生成主链接。管理员可直接点击左下角「App
          推广与落地页配置」在页面内填写双店官方链接与活动编号。
        </Notice>
      ) : null}

      <div className={CARD}>
        <p className="font-bold text-[#17233D]">
          项目 / App：{config?.projectId ?? "AIGUTTA"} · {config?.appName ?? "未配置"}　｜　活动：
          {config?.campaignCode ?? "—"}　｜　接入状态：{statusText(config)}
        </p>
        <p className="mt-1 text-muted-foreground">
          {masterLink
            ? `当前主链接：${masterLink.promotionCode}（追踪编号 ${masterLink.trackingId} · 配置 v${masterLink.activeVersion.versionNo}）`
            : "保存后自动分配稳定主链接与全平台 ?src= 派生地址；生成地址不代表已发布。"}
        </p>
      </div>

      <div className="grid gap-4 sm:grid-cols-3">
        <div className="flex flex-col gap-1.5">
          <Label>推广入口粒度</Label>
          <div className="flex gap-2">
            {(["post", "shared_home"] as const).map((type) => (
              <Button
                key={type}
                type="button"
                size="sm"
                variant={entryType === type ? "default" : "outline"}
                disabled={pending}
                onClick={() => setEntryType(type)}
              >
                {PROMOTION_ENTRY_LABELS[type]}
              </Button>
            ))}
          </div>
        </div>

        <div className="flex flex-col gap-1.5">
          <Label>推广分流方式</Label>
          <div className="flex gap-2">
            {(["direct", "landing"] as const).map((m) => (
              <Button
                key={m}
                type="button"
                size="sm"
                variant={mode === m ? "default" : "outline"}
                disabled={pending}
                onClick={() => setMode(m)}
              >
                {m === "direct" ? "智能直跳（默认）" : "落地页（可选）"}
              </Button>
            ))}
          </div>
        </div>

        <div className="flex flex-col gap-1.5">
          <Label>iOS 归因与降级模式</Label>
          <select
            className="h-9 rounded-md border border-input bg-background px-3 text-sm"
            value={iosFallbackMode}
            disabled={pending}
            onChange={(e) => setIosFallbackMode(e.target.value as IosFallbackMode)}
          >
            <option value="campaign">{IOS_FALLBACK_MODE_LABELS.campaign}</option>
            <option value="plain_store_clicks_only">
              {IOS_FALLBACK_MODE_LABELS.plain_store_clicks_only}
            </option>
          </select>
        </div>
      </div>

      <div className="grid gap-4 sm:grid-cols-2">
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="promo-ios-url">App Store 官方推广链接（HTTPS 白名单）</Label>
          <Textarea
            id="promo-ios-url"
            rows={2}
            value={iosStoreUrl}
            disabled={pending}
            onChange={(e) => setIosStoreUrl(e.target.value)}
            placeholder="https://apps.apple.com/app/apple-store/id...?pt=...&ct=...&mt=8"
          />
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="promo-android-url">Google Play 官方推广链接（HTTPS 白名单）</Label>
          <Textarea
            id="promo-android-url"
            rows={2}
            value={androidStoreUrl}
            disabled={pending}
            onChange={(e) => setAndroidStoreUrl(e.target.value)}
            placeholder="https://play.google.com/store/apps/details?id=...&referrer=..."
          />
        </div>
      </div>

      {sameScopeExisting && targetsChanged ? (
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="promo-version-reason">
            配置版本升级原因（将生成 v{masterLink.activeVersion.versionNo + 1}）
          </Label>
          <Input
            id="promo-version-reason"
            value={reason}
            disabled={pending}
            onChange={(e) => setReason(e.target.value)}
            placeholder="例如：补充 Apple Campaign Token，升级为官方活动归因"
          />
          <p className="text-xs text-muted-foreground">
            升级版本不会新建主链接，也不会把历史普通页点击回填成活动下载；未执行的自动排期任务将暂停待复核。
          </p>
        </div>
      ) : null}

      {mode === "landing" && !config?.landingUrl ? (
        <Notice tone="warning">
          当前受控后台尚未配置已接入的落地页地址，不能启用落地页模式；请切换回默认的“智能直跳”模式，或先由管理员配置落地页。
        </Notice>
      ) : null}

      <div className="rounded-md border border-[#DBE7F8] bg-[#F6FAFF] p-3">
        <Label className="font-normal">
          <Checkbox checked={checkedTargets} onCheckedChange={(val) => setCheckedTargets(val === true)} />
          <span className="text-sm font-medium text-[#1D406B]">
            已核对双店 App ID / 包名、HTTPS 官方商店白名单域名与活动参数（{PROMOTION_MODE_LABELS[mode]}）
          </span>
        </Label>
      </div>

      {error ? (
        <p role="alert" className="text-sm text-[#A42C25]">
          {error}
        </p>
      ) : null}
    </AppDialog>
  );
}

interface DerivedLinksDialogProps {
  onOpenChange: (open: boolean) => void;
  masterLink: MasterLinkView;
  isAdmin: boolean;
  onOpenBind: () => void;
  onOpenPreview: () => void;
  onOpenPlatforms: () => void;
}

export function DerivedLinksDialog({
  onOpenChange,
  masterLink,
  isAdmin,
  onOpenBind,
  onOpenPreview,
  onOpenPlatforms,
}: DerivedLinksDialogProps) {
  async function copyOne(displayName: string, url: string) {
    await writeClipboard(url);
    toast.success(`已复制 ${displayName} 专属推广地址（含 ?src= 渠道尾缀）`);
  }

  async function copyAllWithNames() {
    const lines = masterLink.derivedLinks.map((d) => `${d.displayName}：${d.derivedUrl}`).join("\n");
    await writeClipboard(lines);
    toast.success(`已复制全部 ${masterLink.derivedLinks.length} 个启用平台的专属推广地址`);
  }

  return (
    <AppDialog
      open
      onOpenChange={onOpenChange}
      size="lg"
      className="sm:max-w-[940px]"
      titleClassName="text-[22px]"
      title="已准备全平台专属推广地址"
      description={`${masterLink.promotionCode} · 追踪编号 ${masterLink.trackingId} · 配置 v${masterLink.activeVersion.versionNo} · ${
        masterLink.verificationStatus === "verified" ? "已完成双端试跳核验" : "待双端试跳核验"
      }`}
      footerLeft={
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" onClick={onOpenPreview}>
            预览双端跳转 / 试跳核验
          </Button>
          <Button variant="outline" onClick={onOpenBind}>
            修改双店目标（升版本）
          </Button>
          {isAdmin ? (
            <Button variant="outline" onClick={onOpenPlatforms}>
              管理推广平台字典
            </Button>
          ) : null}
        </div>
      }
      footer={
        <>
          <Button variant="outline" onClick={copyAllWithNames}>
            复制全部（带平台名称）
          </Button>
          <Button onClick={() => onOpenChange(false)}>完成</Button>
        </>
      }
    >
      <div className={CARD}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="font-bold text-[#17233D]">
            内部主链接（仅供系统派生管理，禁止无尾缀直接正式分发）
          </span>
          <StatusPill tone={masterLink.verificationStatus === "verified" ? "success" : "info"}>
            {masterLink.verificationStatus === "verified" ? "试跳已核验" : "待试跳核验"}
          </StatusPill>
        </div>
        <code className="mt-1.5 block rounded bg-white/80 px-2.5 py-1.5 font-mono text-xs text-[#334155]">
          {masterLink.masterUrl}
        </code>
        <p className="mt-1.5 text-xs text-muted-foreground">
          iOS 策略：{IOS_FALLBACK_MODE_LABELS[masterLink.activeVersion.iosFallbackMode]}
          　｜　复制地址不代表已发布，正式发布请提交确认并在发布任务页核对回执。
        </p>
      </div>

      <DataTable
        head={["推广平台", "渠道标识", "平台专属推广地址（含 ?src= 尾缀）", "归因粒度", "操作"]}
        columns={["content", "content", "fill", "content", "content"]}
        empty={masterLink.derivedLinks.length === 0 ? "当前没有启用的推广平台" : undefined}
      >
        {masterLink.derivedLinks.map((item) => (
          <tr key={item.sourceCode}>
            <td className={cellClassName("whitespace-nowrap font-medium")}>{item.displayName}</td>
            <td className={cellClassName("whitespace-nowrap font-mono text-xs")}>{item.sourceCode}</td>
            <td className={cellClassName("break-all font-mono text-xs text-[#0F3D7A]")}>{item.derivedUrl}</td>
            <td className={cellClassName("whitespace-nowrap text-xs text-muted-foreground")}>
              {item.channelTargetVerified ? "渠道独立活动已核验" : "内容级共享活动"}
            </td>
            <td className={cellClassName("whitespace-nowrap")}>
              <Button
                size="sm"
                variant="outline"
                onClick={() => void copyOne(item.displayName, item.derivedUrl)}
              >
                复制地址
              </Button>
            </td>
          </tr>
        ))}
      </DataTable>
    </AppDialog>
  );
}

interface DevicePreviewDialogProps {
  onOpenChange: (open: boolean) => void;
  masterLink: MasterLinkView;
  platforms: PromotionPlatformView[];
  canVerify: boolean;
  onVerified: () => void;
  onBack?: () => void;
}

export function DevicePreviewDialog({
  onOpenChange,
  masterLink,
  platforms,
  canVerify,
  onVerified,
  onBack,
}: DevicePreviewDialogProps) {
  const [srcChoice, setSrcChoice] = useState<string>(masterLink.derivedLinks[0]?.sourceCode ?? "instagram");
  const [osChoice, setOsChoice] = useState<"ios" | "android" | "other">("ios");
  const [refererInput, setRefererInput] = useState("l.instagram.com");
  const [pubInput, setPubInput] = useState("");
  const [testedIos, setTestedIos] = useState(masterLink.testedDevices.includes("ios"));
  const [testedAndroid, setTestedAndroid] = useState(masterLink.testedDevices.includes("android"));
  const [testedOther, setTestedOther] = useState(masterLink.testedDevices.includes("other"));
  const [verifyNote, setVerifyNote] = useState(
    masterLink.verificationNote || "已完成双端试跳与渠道尾缀核对，测试流量未计入正式统计",
  );
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const requestKey = useRequestKey();
  const origin = useOrigin();

  const matchedPlatform = platforms.find((p) => p.sourceCode === srcChoice);
  const verifiedChannelTarget = masterLink.channelTargets.find(
    (ct) => ct.sourceCode === srcChoice && ct.verified,
  );

  const previewTarget =
    osChoice === "ios"
      ? (verifiedChannelTarget?.iosUrl ??
        masterLink.activeVersion.iosStoreUrl ??
        `${origin}/promo/${masterLink.trackingId}`)
      : osChoice === "android"
        ? (verifiedChannelTarget?.androidUrl ??
          masterLink.activeVersion.androidStoreUrl ??
          `${origin}/promo/${masterLink.trackingId}`)
        : `${origin}/promo/${masterLink.trackingId}?os=other${matchedPlatform ? `&src=${matchedPlatform.sourceCode}` : ""}&test=1`;

  const testJumpUrl = (() => {
    try {
      const u = new URL(`/r/${encodeURIComponent(masterLink.slug)}`, origin || "http://localhost:3000");
      if (srcChoice) u.searchParams.set("src", srcChoice);
      if (pubInput.trim()) u.searchParams.set("pub", pubInput.trim());
      u.searchParams.set("test", "1");
      return u.toString();
    } catch {
      return `/r/${encodeURIComponent(masterLink.slug)}?test=1`;
    }
  })();

  async function submitVerification() {
    if (saving) return;
    const devices: ("ios" | "android" | "other")[] = [];
    if (testedIos) devices.push("ios");
    if (testedAndroid) devices.push("android");
    if (testedOther) devices.push("other");
    if (devices.length === 0) {
      setError("请至少勾选一种已完成真实试跳核验的设备");
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const body = { testedDevices: devices, note: verifyNote.trim() };
      await api(`/api/v1/promotion/master-links/${masterLink.id}/verify`, {
        method: "POST",
        body: JSON.stringify({
          requestId: requestKey({ masterLinkId: masterLink.id, ...body }),
          ...body,
        }),
      });
      toast.success("已记录发前双端试跳核验结果");
      onVerified();
      if (onBack) onBack();
      else onOpenChange(false);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setSaving(false);
    }
  }

  return (
    <AppDialog
      open
      onOpenChange={onOpenChange}
      size="lg"
      className="sm:max-w-[880px]"
      titleClassName="text-[22px]"
      title="双端分流与来源识别预览 · 测试流量自动排除"
      description="src 为第一方分发渠道依据；与 Referer 冲突时同时保留两者并按有效 src 归属；缺失或无效 src 归入未识别渠道异常，绝不阻断合法商店跳转。"
      footerLeft={
        <Button
          variant="outline"
          onClick={() => {
            if (onBack) onBack();
            else onOpenChange(false);
          }}
        >
          返回专属地址
        </Button>
      }
      footer={
        canVerify ? (
          <Button onClick={submitVerification} disabled={saving}>
            {saving ? "保存中…" : "登记发前试跳核验通过"}
          </Button>
        ) : (
          <Button onClick={() => onOpenChange(false)}>关闭</Button>
        )
      }
    >
      <div className="grid gap-3 sm:grid-cols-4">
        <div className="flex flex-col gap-1">
          <Label>渠道尾缀 src</Label>
          <select
            className="h-9 rounded-md border border-input bg-background px-2.5 text-sm"
            value={srcChoice}
            onChange={(e) => setSrcChoice(e.target.value)}
          >
            {platforms.map((p) => (
              <option key={p.sourceCode} value={p.sourceCode}>
                {p.displayName} ({p.sourceCode}){p.enabled ? "" : " · 已停用"}
              </option>
            ))}
            <option value="">（缺失 src）</option>
            <option value="invalid_channel_99">INVALID（未知渠道）</option>
          </select>
        </div>

        <div className="flex flex-col gap-1">
          <Label>访问设备 OS</Label>
          <select
            className="h-9 rounded-md border border-input bg-background px-2.5 text-sm"
            value={osChoice}
            onChange={(e) => setOsChoice(e.target.value as "ios" | "android" | "other")}
          >
            <option value="ios">iOS (iPhone / iPad)</option>
            <option value="android">Android</option>
            <option value="other">桌面 / 未知设备</option>
          </select>
        </div>

        <div className="flex flex-col gap-1">
          <Label>观察到的 Referer</Label>
          <Input
            value={refererInput}
            onChange={(e) => setRefererInput(e.target.value)}
            placeholder="如 t.co / 无"
          />
        </div>

        <div className="flex flex-col gap-1">
          <Label>发布实例 pub（可空）</Label>
          <Input value={pubInput} onChange={(e) => setPubInput(e.target.value)} placeholder="如 PUB-1001" />
        </div>
      </div>

      <div className={CARD}>
        <p className="font-bold text-[#17233D]">
          分流与归因判定预览（配置 v{masterLink.activeVersion.versionNo}）
        </p>
        <p className="mt-1">
          识别渠道：
          <strong>
            {matchedPlatform
              ? `${matchedPlatform.displayName}（有效 src=${matchedPlatform.sourceCode}${
                  matchedPlatform.enabled ? "" : "，历史停用平台照常识别与跳转"
                }）`
              : srcChoice === ""
                ? "未识别渠道（缺失 src 参数）"
                : `未识别渠道（无效 src=${srcChoice}）`}
          </strong>
          　｜　观察 Referer：{refererInput.trim() || "无"}
        </p>
        <p>
          原始访问设备 OS：<strong>{osChoice}</strong>　｜　分流动作：
          <strong>
            {osChoice === "ios"
              ? "302 直跳 App Store 官方目标"
              : osChoice === "android"
                ? "302 直跳 Google Play 官方目标"
                : "302 进入首方双店选择页（用户手动选店不篡改原始设备 OS）"}
          </strong>
        </p>
        <code className="mt-1.5 block rounded bg-white px-2.5 py-1.5 font-mono text-xs break-all text-[#0F3D7A]">
          {previewTarget}
        </code>
        <div className="mt-2.5 flex flex-wrap items-center gap-3">
          <a
            href={testJumpUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="text-xs font-medium text-[#095DC2] hover:underline"
          >
            打开真实试跳链接（自动带 test=1，排除正式统计）↗
          </a>
        </div>
      </div>

      {canVerify ? (
        <div className="flex flex-col gap-3 rounded-lg border border-[#DBE7F8] bg-[#F8FBFF] p-4">
          <p className="text-sm font-bold text-[#17233D]">发前双端试跳核验留痕</p>
          <div className="flex flex-wrap gap-5 text-sm">
            <Label className="font-normal">
              <Checkbox checked={testedIos} onCheckedChange={(v) => setTestedIos(v === true)} />
              <span>iOS 设备已试跳</span>
            </Label>
            <Label className="font-normal">
              <Checkbox checked={testedAndroid} onCheckedChange={(v) => setTestedAndroid(v === true)} />
              <span>Android 设备已试跳</span>
            </Label>
            <Label className="font-normal">
              <Checkbox checked={testedOther} onCheckedChange={(v) => setTestedOther(v === true)} />
              <span>桌面双店兜底页已核对</span>
            </Label>
          </div>
          <Input
            value={verifyNote}
            onChange={(e) => setVerifyNote(e.target.value)}
            placeholder="填写试跳核验说明"
          />
        </div>
      ) : null}

      {error ? (
        <p role="alert" className="text-sm text-[#A42C25]">
          {error}
        </p>
      ) : null}
    </AppDialog>
  );
}

interface PlatformDictionaryDialogProps {
  onOpenChange: (open: boolean) => void;
  platforms: PromotionPlatformView[];
  onChanged: () => void;
  onBack?: () => void;
}

export function PlatformDictionaryDialog({
  onOpenChange,
  platforms,
  onChanged,
  onBack,
}: PlatformDictionaryDialogProps) {
  const [newName, setNewName] = useState("");
  const [newCode, setNewCode] = useState("");
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const requestKey = useRequestKey();

  async function addCustomPlatform() {
    if (pending) return;
    setPending(true);
    setError(null);
    const body = {
      displayName: newName.trim(),
      sourceCode: newCode.trim().toLowerCase(),
    };
    try {
      const created = await api<Jsonified<PromotionPlatformView>>("/api/v1/promotion/platforms", {
        method: "POST",
        body: JSON.stringify({ requestId: requestKey(body), ...body }),
      });
      toast.success(`已新增自定义推广平台 ${created.displayName}（?src=${created.sourceCode} 自动派生）`);
      setNewName("");
      setNewCode("");
      onChanged();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setPending(false);
    }
  }

  async function toggleEnabled(p: PromotionPlatformView) {
    if (pending) return;
    setPending(true);
    setError(null);
    try {
      await api(`/api/v1/promotion/platforms/${p.id}`, {
        method: "PATCH",
        body: JSON.stringify({ enabled: !p.enabled }),
      });
      toast.success(
        !p.enabled
          ? `已重新启用 ${p.displayName}`
          : `已停用 ${p.displayName}（禁止新分发，历史已发短链照常识别与跳转）`,
      );
      onChanged();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setPending(false);
    }
  }

  async function saveRename(id: string) {
    if (pending || !renameValue.trim()) return;
    setPending(true);
    setError(null);
    try {
      await api(`/api/v1/promotion/platforms/${id}`, {
        method: "PATCH",
        body: JSON.stringify({ displayName: renameValue.trim() }),
      });
      toast.success("平台显示名称已更新（source_code 保持不变）");
      setRenamingId(null);
      onChanged();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setPending(false);
    }
  }

  return (
    <AppDialog
      open
      onOpenChange={onOpenChange}
      size="lg"
      className="sm:max-w-[880px]"
      titleClassName="text-[22px]"
      title="受控配置 · 推广平台字典"
      description="预置 7 个主流平台，管理员可新增自定义推广平台。source_code 一经创建永久保留、不复用不改写；停用仅阻止新分发，保留历史识别与合法跳转。"
      footerLeft={
        onBack ? (
          <Button variant="outline" onClick={onBack}>
            返回专属地址
          </Button>
        ) : undefined
      }
      footer={<Button onClick={() => onOpenChange(false)}>关闭</Button>}
    >
      <div className="flex flex-col gap-3 rounded-lg border border-[#DBE7F8] bg-[#F7FAFF] p-4">
        <p className="text-sm font-bold text-[#17233D]">新增自定义推广平台</p>
        <div className="grid gap-3 sm:grid-cols-3">
          <Input
            value={newName}
            disabled={pending}
            onChange={(e) => setNewName(e.target.value)}
            placeholder="平台名称（如 小红书 / Newsletter）"
          />
          <Input
            value={newCode}
            disabled={pending}
            onChange={(e) => setNewCode(e.target.value)}
            placeholder="唯一 source_code（如 xiaohongshu）"
          />
          <Button onClick={addCustomPlatform} disabled={pending || !newName.trim() || !newCode.trim()}>
            新增并自动派生链接
          </Button>
        </div>
        <p className="text-xs text-muted-foreground">
          自动去除首尾空格并转为小写，仅允许英文字母、数字、下划线和连字符，系统保留字不可用。
        </p>
      </div>

      <DataTable
        head={["平台名称", "唯一 source_code", "类型 / 状态", "操作"]}
        columns={["fill", "content", "content", "content"]}
      >
        {platforms.map((p) => (
          <tr key={p.id}>
            <td className={cellClassName()}>
              {renamingId === p.id ? (
                <div className="flex items-center gap-2">
                  <Input
                    value={renameValue}
                    onChange={(e) => setRenameValue(e.target.value)}
                    className="h-8 max-w-[200px]"
                  />
                  <Button size="sm" onClick={() => void saveRename(p.id)} disabled={pending}>
                    保存
                  </Button>
                  <Button size="sm" variant="outline" onClick={() => setRenamingId(null)}>
                    取消
                  </Button>
                </div>
              ) : (
                <span className="font-medium">{p.displayName}</span>
              )}
            </td>
            <td className={cellClassName("whitespace-nowrap font-mono text-xs")}>{p.sourceCode}</td>
            <td className={cellClassName("whitespace-nowrap")}>
              <StatusPill tone={p.enabled ? "success" : "neutral"}>
                {p.enabled ? "已启用" : "已停用"}
              </StatusPill>{" "}
              <span className="ml-1 text-xs text-muted-foreground">{p.isBuiltin ? "预置" : "自定义"}</span>
            </td>
            <td className={cellClassName("whitespace-nowrap")}>
              <div className="flex gap-2">
                <Button
                  size="sm"
                  variant="outline"
                  disabled={pending}
                  onClick={() => {
                    setRenamingId(p.id);
                    setRenameValue(p.displayName);
                  }}
                >
                  改名
                </Button>
                <Button size="sm" variant="outline" disabled={pending} onClick={() => void toggleEnabled(p)}>
                  {p.enabled ? "停用" : "启用"}
                </Button>
              </div>
            </td>
          </tr>
        ))}
      </DataTable>

      {error ? (
        <p role="alert" className="text-sm text-[#A42C25]">
          {error}
        </p>
      ) : null}
    </AppDialog>
  );
}

interface PromotionConfigDialogProps {
  onOpenChange: (open: boolean) => void;
  config: AppPromotionConfig | null;
  entryCode: string | null;
  isAdmin?: boolean;
  onSaved?: () => void;
  onBack?: () => void;
}

function integrationRows(config: AppPromotionConfig | null, entryCode: string, origin: string) {
  let landing = "未配置";
  if (config?.landingUrl) {
    const url = new URL(config.landingUrl);
    url.searchParams.set("trk", entryCode);
    landing = url.toString();
  }
  return [
    [
      "自研智能推广主链接（默认直跳模式）",
      `${origin}/r/${entryCode.toLowerCase()}?src=instagram`,
      "按访问设备 UA 自动 302 分流至 App Store / Google Play 官方目标，未知设备展示首方双店选择页。",
    ],
    [
      "可选落地页入口链接",
      `${origin}/api/promotion/visit/${entryCode}`,
      "落地页模式下记一次入口访问，再跳到带推广编号的落地页。",
    ],
    ["落地页地址", landing, "落地页从网址里的 trk 读到推广编号，继续传给两个下载按钮。"],
    [
      "上报到达（落地页模式）",
      `POST ${origin}/api/promotion/arrival`,
      "请求体 { entryCode, sessionKey }：页面真实加载后调用，同一次访问只算一次。",
    ],
    [
      "iOS / Android 下载按钮（落地页模式）",
      `${origin}/api/promotion/store/${entryCode}/ios?a=动作编号`,
      "记一次跳转后转向已核验的官方商店地址；同一次点击重试沿用同一动作编号。",
    ],
  ] as const;
}

export function PromotionConfigDialog({
  onOpenChange,
  config,
  entryCode,
  isAdmin = false,
  onSaved,
  onBack,
}: PromotionConfigDialogProps) {
  const [mode, setMode] = useState<"view" | "edit" | "routes">(() => (isAdmin && !config ? "edit" : "view"));
  const [appName, setAppName] = useState(config?.appName ?? "AIGUTTA");
  const [appId, setAppId] = useState(config?.appId ?? "GUTTA_APP");
  const [campaignCode, setCampaignCode] = useState(config?.campaignCode ?? "CAMP-APP-US");
  const [iosStoreUrl, setIosStoreUrl] = useState(config?.iosStoreUrl ?? "");
  const [androidStoreUrl, setAndroidStoreUrl] = useState(config?.androidStoreUrl ?? "");
  const [iosFallbackMode, setIosFallbackMode] = useState<IosFallbackMode>(
    config?.iosFallbackMode ?? "campaign",
  );
  const [shortLinkDomain, setShortLinkDomain] = useState(config?.shortLinkDomain ?? "");
  const [landingUrl, setLandingUrl] = useState(config?.landingUrl ?? "");
  const [allowedHostsText, setAllowedHostsText] = useState(
    (config?.allowedStoreHosts ?? DEFAULT_ALLOWED_STORE_HOSTS).join(", "),
  );
  const [integrationStatus, setIntegrationStatus] = useState<AppPromotionConfig["integrationStatus"]>(
    config?.integrationStatus ?? "verified",
  );
  const [note, setNote] = useState(config?.note ?? "");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const origin = useOrigin();
  const code = entryCode ?? "trk-1001";

  async function saveConfig() {
    if (saving) return;
    setSaving(true);
    setError(null);
    const hosts = allowedHostsText
      .split(/[\s,，、]+/)
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean);
    try {
      await api("/api/v1/promotion/config", {
        method: "PUT",
        body: JSON.stringify({
          projectId: config?.projectId ?? "AIGUTTA",
          appId: appId.trim() || "GUTTA_APP",
          appName: appName.trim(),
          campaignCode: campaignCode.trim(),
          iosStoreUrl: iosStoreUrl.trim(),
          iosFallbackMode,
          androidStoreUrl: androidStoreUrl.trim(),
          landingUrl: landingUrl.trim(),
          shortLinkDomain: shortLinkDomain.trim(),
          allowedStoreHosts: hosts.length > 0 ? hosts : [...DEFAULT_ALLOWED_STORE_HOSTS],
          integrationStatus,
          note: note.trim(),
        }),
      });
      toast.success("已保存 App 推广与双店基础配置");
      setMode("view");
      onSaved?.();
      if (!onBack) onOpenChange(false);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setSaving(false);
    }
  }

  return (
    <AppDialog
      open
      onOpenChange={(next) => {
        if (!saving) onOpenChange(next);
      }}
      size="lg"
      className="sm:max-w-[960px]"
      titleClassName="text-[22px]"
      title="App 推广与双模路由接入配置 · P0"
      description="默认启用自研智能短链按设备直跳双店，无需外部短链服务或落地页即可全平台分发；管理员可在页面直接维护双店官方链接与活动编号。"
      footerLeft={
        <div className="flex flex-wrap gap-2">
          <Button
            variant="outline"
            disabled={saving}
            onClick={() => {
              if (mode !== "view" && config) setMode("view");
              else if (onBack) onBack();
              else onOpenChange(false);
            }}
          >
            {mode !== "view" && config ? "返回概览" : onBack ? "返回" : "关闭"}
          </Button>
          {mode !== "routes" ? (
            <Button variant="outline" disabled={saving} onClick={() => setMode("routes")}>
              查看路由与联调地址
            </Button>
          ) : null}
        </div>
      }
      footer={
        mode === "edit" && isAdmin ? (
          <>
            {config ? (
              <Button variant="outline" disabled={saving} onClick={() => setMode("view")}>
                取消编辑
              </Button>
            ) : null}
            <Button onClick={saveConfig} disabled={saving}>
              {saving ? "保存中…" : "保存推广配置"}
            </Button>
          </>
        ) : isAdmin ? (
          <Button onClick={() => setMode("edit")}>编辑基础配置</Button>
        ) : (
          <Button onClick={() => onOpenChange(false)}>完成</Button>
        )
      }
    >
      {mode === "routes" ? (
        <div className="flex flex-col gap-4">
          <dl className="flex flex-col gap-3 text-sm">
            {integrationRows(config, code, origin).map(([name, address, noteText]) => (
              <div key={name} className="rounded-lg bg-[#F2F7FF] p-4">
                <dt className="font-bold">{name}</dt>
                <dd className="break-all font-mono text-xs text-[#17385F]">{address}</dd>
                <dd className="mt-1 text-muted-foreground">{noteText}</dd>
              </div>
            ))}
          </dl>
        </div>
      ) : mode === "edit" && isAdmin ? (
        <div className="flex flex-col gap-3.5">
          <div className="grid gap-3 sm:grid-cols-3">
            <div className="flex flex-col gap-1">
              <Label htmlFor="cfg-app-name">App 名称</Label>
              <Input
                id="cfg-app-name"
                value={appName}
                disabled={saving}
                onChange={(e) => setAppName(e.target.value)}
                placeholder="例如：AIGUTTA"
              />
            </div>
            <div className="flex flex-col gap-1">
              <Label htmlFor="cfg-app-id">App 唯一标识（appId）</Label>
              <Input
                id="cfg-app-id"
                value={appId}
                disabled={saving}
                onChange={(e) => setAppId(e.target.value)}
                placeholder="例如：GUTTA_APP"
              />
            </div>
            <div className="flex flex-col gap-1">
              <Label htmlFor="cfg-campaign-code">活动编号（campaignCode）</Label>
              <Input
                id="cfg-campaign-code"
                value={campaignCode}
                disabled={saving}
                onChange={(e) => setCampaignCode(e.target.value)}
                placeholder="例如：CAMP-APP-US"
              />
            </div>
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <div className="flex flex-col gap-1">
              <Label htmlFor="cfg-ios-url">默认 App Store 官方推广链接</Label>
              <Textarea
                id="cfg-ios-url"
                rows={2}
                value={iosStoreUrl}
                disabled={saving}
                onChange={(e) => setIosStoreUrl(e.target.value)}
                placeholder="https://apps.apple.com/app/apple-store/id...?pt=...&ct=...&mt=8"
              />
            </div>
            <div className="flex flex-col gap-1">
              <Label htmlFor="cfg-android-url">默认 Google Play 官方推广链接</Label>
              <Textarea
                id="cfg-android-url"
                rows={2}
                value={androidStoreUrl}
                disabled={saving}
                onChange={(e) => setAndroidStoreUrl(e.target.value)}
                placeholder="https://play.google.com/store/apps/details?id=...&referrer=..."
              />
            </div>
          </div>

          <div className="grid gap-3 sm:grid-cols-3">
            <div className="flex flex-col gap-1">
              <Label htmlFor="cfg-ios-fallback">默认 iOS 归因策略</Label>
              <select
                id="cfg-ios-fallback"
                className="h-9 rounded-md border border-input bg-background px-2.5 text-sm"
                value={iosFallbackMode}
                disabled={saving}
                onChange={(e) => setIosFallbackMode(e.target.value as IosFallbackMode)}
              >
                <option value="campaign">{IOS_FALLBACK_MODE_LABELS.campaign}</option>
                <option value="plain_store_clicks_only">
                  {IOS_FALLBACK_MODE_LABELS.plain_store_clicks_only}
                </option>
              </select>
            </div>
            <div className="flex flex-col gap-1">
              <Label htmlFor="cfg-status">接入核验状态</Label>
              <select
                id="cfg-status"
                className="h-9 rounded-md border border-input bg-background px-2.5 text-sm"
                value={integrationStatus}
                disabled={saving}
                onChange={(e) =>
                  setIntegrationStatus(e.target.value as AppPromotionConfig["integrationStatus"])
                }
              >
                <option value="verified">{INTEGRATION_STATUS_LABELS.verified}</option>
                <option value="pending">{INTEGRATION_STATUS_LABELS.pending}</option>
                <option value="not_connected">{INTEGRATION_STATUS_LABELS.not_connected}</option>
              </select>
            </div>
            <div className="flex flex-col gap-1">
              <Label htmlFor="cfg-domain">自有短链域名（留空默认用本站 /r）</Label>
              <Input
                id="cfg-domain"
                value={shortLinkDomain}
                disabled={saving}
                onChange={(e) => setShortLinkDomain(e.target.value)}
                placeholder="例如：https://go.aigutta.com"
              />
            </div>
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <div className="flex flex-col gap-1">
              <Label htmlFor="cfg-landing">可选落地页地址（智能直跳模式可留空）</Label>
              <Input
                id="cfg-landing"
                value={landingUrl}
                disabled={saving}
                onChange={(e) => setLandingUrl(e.target.value)}
                placeholder="https://aigutta.com/download"
              />
            </div>
            <div className="flex flex-col gap-1">
              <Label htmlFor="cfg-hosts">安全商店域名白名单（逗号分隔）</Label>
              <Input
                id="cfg-hosts"
                value={allowedHostsText}
                disabled={saving}
                onChange={(e) => setAllowedHostsText(e.target.value)}
              />
            </div>
          </div>

          <div className="flex flex-col gap-1">
            <Label htmlFor="cfg-note">配置说明（可选）</Label>
            <Input
              id="cfg-note"
              value={note}
              disabled={saving}
              onChange={(e) => setNote(e.target.value)}
              placeholder="例如：北美活动默认双店官方活动参数"
            />
          </div>

          {error ? (
            <p role="alert" className="text-sm text-[#A42C25]">
              {error}
            </p>
          ) : null}
        </div>
      ) : (
        <div className="flex flex-col gap-3">
          <div className={CARD}>
            <p className="font-bold">App 与活动基础配置</p>
            <p>
              App：{config?.appName ?? "未配置"}（{config?.appId ?? "—"}）　｜　活动：
              {config?.campaignCode ?? "—"}　｜　状态：{statusText(config)}
            </p>
            <p className="break-all">App Store：{config?.iosStoreUrl ?? "未配置"}</p>
            <p className="break-all">Google Play：{config?.androidStoreUrl ?? "未配置"}</p>
            <p className="break-all">
              可选落地页：{config?.landingUrl ?? "未配置（默认直跳双店模式无需落地页）"}
            </p>
            <p>自有短链域名：{config?.shortLinkDomain || `${origin}/r/*（本站第一方路由）`}</p>
            {config?.note ? <p className="text-muted-foreground">备注：{config.note}</p> : null}
          </div>
          <div className={CARD}>
            <p className="font-bold">安全白名单域名</p>
            <p>
              {config?.allowedStoreHosts.join("、") ?? "apps.apple.com、itunes.apple.com、play.google.com"}
            </p>
            <p className="mt-1 text-xs text-muted-foreground">
              仅允许重定向至通过白名单核验的官方 HTTPS 商店地址，防止开放重定向风险。
            </p>
          </div>
        </div>
      )}
    </AppDialog>
  );
}
