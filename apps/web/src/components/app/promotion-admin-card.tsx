"use client";

// 管理员在“AI 接入与令牌”设置页直接可视化维护 App 推广基础配置与推广平台字典。

import type { PromotionPlatformView } from "@geo-platform/core";
import { type AppPromotionConfig, INTEGRATION_STATUS_LABELS } from "@geo-platform/shared";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Panel } from "@/components/app/panel";
import { PlatformDictionaryDialog, PromotionConfigDialog } from "@/components/app/promotion-bind-dialogs";
import { StatusPill } from "@/components/app/status-pill";
import { Button } from "@/components/ui/button";

export function PromotionAdminCard({
  config,
  platforms,
}: {
  config: AppPromotionConfig | null;
  platforms: PromotionPlatformView[];
}) {
  const router = useRouter();
  const [dialog, setDialog] = useState<"config" | "platforms" | null>(null);

  return (
    <>
      <Panel
        title="App 推广与平台字典（受控配置）"
        description="维护 App 活动编号、默认双店官方推广链接、安全域名白名单与推广渠道字典。"
      >
        <div className="flex flex-col gap-3 text-sm">
          <div className="flex flex-wrap items-center gap-2">
            <span>
              当前配置：
              {config ? `${config.appName}（${config.appId}） · 活动 ${config.campaignCode}` : "尚未初始化"}
            </span>
            <StatusPill
              tone={config?.integrationStatus === "verified" ? "success" : config ? "info" : "danger"}
            >
              {config ? INTEGRATION_STATUS_LABELS[config.integrationStatus] : "待配置"}
            </StatusPill>
            <span className="text-xs text-muted-foreground">
              · 已启用推广平台 {platforms.filter((p) => p.enabled).length} / {platforms.length} 个
            </span>
          </div>
          <div className="flex flex-wrap gap-2.5">
            <Button size="sm" onClick={() => setDialog("config")}>
              {config ? "编辑 App 推广基础配置" : "初始化 App 推广基础配置"}
            </Button>
            <Button size="sm" variant="outline" onClick={() => setDialog("platforms")}>
              管理推广平台字典
            </Button>
          </div>
        </div>
      </Panel>

      {dialog === "config" ? (
        <PromotionConfigDialog
          onOpenChange={(next) => {
            if (!next) setDialog(null);
          }}
          config={config}
          entryCode={null}
          isAdmin
          onSaved={() => router.refresh()}
        />
      ) : null}
      {dialog === "platforms" ? (
        <PlatformDictionaryDialog
          onOpenChange={(next) => {
            if (!next) setDialog(null);
          }}
          platforms={platforms}
          onChanged={() => router.refresh()}
        />
      ) : null}
    </>
  );
}
