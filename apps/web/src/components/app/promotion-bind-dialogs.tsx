"use client";

// App 推广的两个说明性弹窗（交互原型“选择 App 并绑定本次推广入口”“App 与落地页接入配置”）。
// 接入配置由受控后台维护，运营在这里只读选择并复用；绑定只记在稿件上，“确认发布”时才锁定到任务。

import type { PromotionBindingView } from "@geo-platform/core";
import {
  type AppPromotionConfig,
  INTEGRATION_STATUS_LABELS,
  PROMOTION_ENTRY_LABELS,
  type PromotionEntryType,
} from "@geo-platform/shared";
import { useState } from "react";
import { toast } from "sonner";
import { AppDialog } from "@/components/app/app-dialog";
import { Notice } from "@/components/app/notice";
import { Button } from "@/components/ui/button";
import { api, errorMessage, type Jsonified } from "@/lib/api-client";
import { useRequestKey } from "@/lib/request-key";

/** 说明卡片：浅蓝底，和交互原型一致。 */
const CARD = "rounded-lg bg-[#F2F7FF] p-4 text-sm leading-[1.55] break-words";

/** 弹窗打开后读浏览器地址，用来拼出给页面研发照抄的真实接入地址。 */
function useOrigin(): string {
  const [origin] = useState(() => (typeof window === "undefined" ? "" : window.location.origin));
  return origin;
}

/** 接入状态：还没配置时说“未配置”，不冒充“未接入”。 */
function statusText(config: AppPromotionConfig | null): string {
  return config ? INTEGRATION_STATUS_LABELS[config.integrationStatus] : "未配置";
}

interface PromotionBindDialogProps {
  onOpenChange: (open: boolean) => void;
  contentId: string;
  /** 稿件当前生效的推广入口；没有就是普通内容 */
  binding: PromotionBindingView | null;
  /** 受控后台维护的接入配置；还没配置时不能绑定 */
  config: AppPromotionConfig | null;
  /** 绑定成功：页面重新读取 */
  onBound: () => void;
  /** “查看落地页接入配置” */
  onShowConfig: () => void;
}

export function PromotionBindDialog({
  onOpenChange,
  contentId,
  binding,
  config,
  onBound,
  onShowConfig,
}: PromotionBindDialogProps) {
  // 每次打开都从稿件当前的发布目的开始选。
  const [choice, setChoice] = useState<PromotionEntryType>(binding?.entryType ?? "post");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const requestKey = useRequestKey();
  const origin = useOrigin();

  const unchanged = binding?.entryType === choice;
  // 独立帖子入口的推广编号保存时才生成；共用主页入口用的就是活动编号。
  const code =
    unchanged && binding ? binding.entryCode : choice === "shared_home" ? (config?.campaignCode ?? "") : "";
  const codeLabel = code || (choice === "post" ? "保存后生成" : "—");

  async function save() {
    if (pending) return;
    // 入口没变就不用再发请求：重复绑定会换一个新的推广编号。
    if (unchanged) {
      onOpenChange(false);
      return;
    }
    setPending(true);
    setError(null);
    const body = { contentId, entryType: choice };
    try {
      const saved = await api<Jsonified<PromotionBindingView>>("/api/v1/promotion/bindings", {
        method: "POST",
        body: JSON.stringify({ requestId: requestKey(body), ...body }),
      });
      toast.success(`已绑定${PROMOTION_ENTRY_LABELS[saved.entryType]} ${saved.entryCode}，确认发布时锁定`);
      onOpenChange(false);
      onBound();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setPending(false);
    }
  }

  const placeholder = code || "推广编号";

  return (
    <AppDialog
      open
      onOpenChange={(next) => {
        if (!pending) onOpenChange(next);
      }}
      size="lg"
      className="sm:max-w-[880px]"
      titleClassName="text-[23px]"
      title="选择 App 并绑定本次推广入口"
      description="仅 App 推广启用；普通内容沿用原发布流程。接入配置由受控后台维护，运营只读选择并复用。"
      footerLeft={
        <Button variant="outline" onClick={onShowConfig} disabled={pending}>
          查看落地页接入配置
        </Button>
      }
      footer={
        <>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={pending}>
            取消
          </Button>
          <Button onClick={save} disabled={pending || !config}>
            {pending ? "保存中…" : "保存并绑定"}
          </Button>
        </>
      }
    >
      {!config ? (
        <Notice tone="warning">
          还没有配置 App 推广的接入信息，暂时不能绑定。请管理员先用运维命令 app-promotion-set 完成接入配置。
        </Notice>
      ) : null}

      <div className={CARD}>
        <p>
          App：{config?.appName ?? "未配置"}（只读选择）　｜　活动：{config?.campaignCode ?? "—"}
        </p>
        <p>
          落地页：{config?.landingUrl ?? "未配置"}；接入状态：{statusText(config)}
          。未接入时提示负责人，不能将链路标为可用。
        </p>
      </div>

      <div className={`${CARD} flex flex-wrap items-end justify-between gap-3`}>
        <div>
          <p>
            当前入口：{PROMOTION_ENTRY_LABELS[choice]} · {codeLabel}
          </p>
          <p>可证实的独立入口指标按帖查看；最终官方归属以报表为准。</p>
        </div>
        <div className="flex gap-2">
          {(["post", "shared_home"] as const).map((type) => (
            <Button
              key={type}
              variant={choice === type ? "default" : "outline"}
              size="sm"
              aria-pressed={choice === type}
              disabled={pending}
              onClick={() => setChoice(type)}
            >
              选择{PROMOTION_ENTRY_LABELS[type]}
            </Button>
          ))}
        </div>
      </div>

      <div className={CARD}>
        <p>落地页下载按钮使用平台专用跳转地址</p>
        <p className="break-all">
          iOS：{origin}/api/promotion/store/{placeholder}/ios
        </p>
        <p className="break-all">
          Android：{origin}/api/promotion/store/{placeholder}/android
        </p>
        <p>页面继续传递推广编号及访问凭据；平台记录后转向已核验的双店活动目标。</p>
      </div>

      <div className={CARD}>
        <p>首次接入由页面研发/供应商完成，运营后续直接复用</p>
        <p className="break-all">
          ① 帖子里的入口链接 {origin}/api/promotion/visit/{placeholder}
          ：记一次入口访问，再跳到带推广编号的落地页　② 页面真实加载后上报到达　③
          替换两个下载按钮，保留推广编号　④ 核对平台跳转记录与商店最终活动目标
        </p>
        <p>无页面则交付一张简单公开介绍页；仅保存页面网址不能完成接入。</p>
      </div>

      <div className={CARD}>
        <p>保存为本次内容的草稿配置，最终「确认发布」时锁定快照。</p>
        <p>已发后关联真实原帖；修改配置重新核验并保留旧版本。</p>
        <p>平台记录的是商店跳转次数；首次下载/完成安装由官方报表另行确认。</p>
        <p>同一活动与报表只保存一份，任务详情和运营总览读取同一份有效结果。</p>
      </div>

      <p className="text-xs text-muted-foreground">
        接入状态以受控后台的配置为准；正式上线须用真实 App、页面、账号和报告验收。
      </p>
      {error ? (
        <p role="alert" className="text-[#A42C25]">
          {error}
        </p>
      ) : null}
    </AppDialog>
  );
}

interface PromotionConfigDialogProps {
  onOpenChange: (open: boolean) => void;
  config: AppPromotionConfig | null;
  /** 已经生成的推广编号：有就把接入地址拼成可以直接照抄的样子 */
  entryCode: string | null;
  /** 从绑定弹窗进来时的“返回”：回到绑定弹窗 */
  onBack?: () => void;
}

/** “查看按钮与联调记录”里列出的地址：名称、地址、给页面研发的一句话说明。 */
function integrationRows(config: AppPromotionConfig | null, entryCode: string, origin: string) {
  let landing = "未配置";
  if (config?.landingUrl) {
    const url = new URL(config.landingUrl);
    url.searchParams.set("trk", entryCode);
    landing = url.toString();
  }
  return [
    [
      "帖子里的入口链接",
      `${origin}/api/promotion/visit/${entryCode}`,
      "访客打开后记一次入口访问，再跳到落地页。",
    ],
    ["落地页地址", landing, "落地页从网址里的 trk 读到推广编号，继续传给两个下载按钮。"],
    [
      "上报到达",
      `POST ${origin}/api/promotion/arrival`,
      "请求体 { entryCode, sessionKey }：页面真实加载后调用，同一次访问只算一次。",
    ],
    [
      "iOS 下载按钮",
      `${origin}/api/promotion/store/${entryCode}/ios?a=动作编号`,
      "记一次跳转后转向已核验的 App Store 活动地址；同一次点击的重试用同一个动作编号。",
    ],
    [
      "Android 下载按钮",
      `${origin}/api/promotion/store/${entryCode}/android?a=动作编号`,
      "记一次跳转后转向已核验的 Google Play 商店地址；重试同上。",
    ],
  ] as const;
}

export function PromotionConfigDialog({
  onOpenChange,
  config,
  entryCode,
  onBack,
}: PromotionConfigDialogProps) {
  // “查看按钮与联调记录”展开真实的接入地址；“返回”收起。
  const [details, setDetails] = useState(false);
  const origin = useOrigin();
  const code = entryCode ?? "推广编号";

  return (
    <AppDialog
      open
      onOpenChange={onOpenChange}
      size="lg"
      className="sm:max-w-[1020px]"
      titleClassName="text-[22px]"
      title="App 与落地页接入配置 · P0"
      description="由受控后台维护，运营只读选择并复用。接入状态以联调检查的结果为准，正式上线需用真实 App 核验。"
      footerLeft={
        <Button
          variant="outline"
          onClick={() => {
            // 从绑定弹窗进来的回到绑定弹窗，否则关掉弹窗。
            if (onBack) onBack();
            else onOpenChange(false);
          }}
        >
          返回
        </Button>
      }
      footer={
        details ? (
          <Button variant="outline" onClick={() => setDetails(false)}>
            收起接入地址
          </Button>
        ) : (
          <Button onClick={() => setDetails(true)}>查看按钮与联调记录</Button>
        )
      }
    >
      {details ? (
        <div className="flex flex-col gap-4">
          <dl className="flex flex-col gap-3 text-sm">
            {integrationRows(config, code, origin).map(([name, address, note]) => (
              <div key={name} className="rounded-lg bg-[#F2F7FF] p-4">
                <dt className="font-bold">{name}</dt>
                <dd className="break-all text-[#17385F]">{address}</dd>
                <dd className="text-muted-foreground">{note}</dd>
              </div>
            ))}
          </dl>
          <div className={CARD}>
            <p>联调检查：页面到达、双店按钮、编号传递、平台记录、最终商店目标；首次接入核验后重复使用。</p>
            <p>同一按钮动作的请求重试只计一次；下载/安装另查官方报告。</p>
          </div>
        </div>
      ) : (
        <>
          <div className={CARD}>
            <p>
              已预置 App：{config?.appName ?? "未配置"}　｜　活动：{config?.campaignCode ?? "—"}
              　｜　接入状态：{statusText(config)}
            </p>
            <p>上线核验：App 名称、App Store App ID、Android 包名及双店账号权限。</p>
            <p className="break-all">
              最终目标：App Store 活动链接 {config?.iosStoreUrl ?? "未配置"}；Google Play 商店地址{" "}
              {config?.androidStoreUrl ?? "未配置"}。普通运营不用逐帖填写。
            </p>
          </div>
          <div className={CARD}>
            <p>
              落地页是一张用户可公开访问的 App 介绍下载页，提供 iOS / Android 两个下载入口（当前：
              {config?.landingUrl ?? "未配置"}）。
            </p>
            <p>已有页面：由页面研发或供应商接入；没有页面：品牌运营提供介绍，设计/研发交付简单固定模板页。</p>
            <p>P0 只交付该页面及统计接入；完整官网和可视化建站按后续范围实施。</p>
          </div>
          <div className={CARD}>
            <p>① 帖子推广入口把推广编号传给落地页；页面真实加载后上报到达。</p>
            <p>② 页面继续把推广编号、访问凭据传给两个下载按钮，按钮使用营销平台专用跳转地址。</p>
            <p>③ 用户点击 → 平台保存有效跳转 → 自动前往后台核验的商店活动地址。</p>
            <p>仅保存页面网址不能完成接入；未经页面配合，实际到达和按钮追踪标为「未接入」。</p>
          </div>
          <div className={CARD}>
            <p className="break-all">
              iOS 按钮示例：{origin}/api/promotion/store/{code}/ios
            </p>
            <p className="break-all">
              Android 按钮示例：{origin}/api/promotion/store/{code}/android
            </p>
            <p>
              推广编号随页面访问传递；共用主页按活动/渠道使用同一入口。最终官方活动标记保留，不用内部编号替代。
            </p>
          </div>
          <div className={CARD}>
            <p>页面负责人：页面研发 / 供应商　｜　内容与目标核验：品牌运营　｜　平台接口：平台研发</p>
            <p>联调检查：页面到达、双店按钮、编号传递、平台记录、最终商店目标；首次接入核验后重复使用。</p>
            <p>同一按钮动作的请求重试只计一次；下载/安装另查官方报告。任务与总览共用唯一来源。</p>
          </div>
          <p className="text-xs text-muted-foreground">未回传的官方结果保留待验。</p>
        </>
      )}
    </AppDialog>
  );
}
