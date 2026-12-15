"use client";

// 选择或上传授权图片（交互原型 02.02、03 的“上传授权图片”）：图库和上传是同一个弹窗里的两步，
// 用“图片来源”下拉进入上传，上传这一步用“返回选图”回来。
// 上传按原型分三个状态：填写 → 上传处理中 → 图片许可校验失败；校验没过时已选的文件和填写的内容都保留。
// 上传前的检查见 asset-upload-flow.ts，服务端还会再核对一次。

import type { AssetView } from "@geo-platform/core";
import { ASSET_PURPOSE, assetMimeTypes, isVideoMimeType, LIMITS } from "@geo-platform/shared";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { AppDialog } from "@/components/app/app-dialog";
import { findUploadProblem, type UploadStage, uploadTitle } from "@/components/app/asset-upload-flow";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { ApiError, apiWithProgress, errorMessage, type Jsonified } from "@/lib/api-client";
import { formatDate } from "@/lib/format";
import { generateUuid } from "@/lib/request-key";

/** 原型里上传这一步的标题是 21 号，右上角没有“关闭”，靠底部的“返回选图”回来。 */
const TITLE_CLASS_NAME = "text-[21px] leading-snug font-bold text-[#19283A]";

/** 许可没登记好时“图片许可校验失败”里的一句话。validityMissing：既没填有效期也没勾长期许可，原型在这一栏标红“有效期缺失”。 */
interface UploadFailure {
  message: string;
  validityMissing: boolean;
}

interface AssetPickerDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  assets: AssetView[];
  selectedIds: string[];
  /** 点“选用图片”或上传成功时带回选中的图片 */
  onApply: (ids: string[]) => void;
  /** 上传成功后把新素材交给页面，下次打开弹窗时它已经在列表里 */
  onUploaded: (asset: AssetView) => void;
}

/** 许可是否已经到期：到期的图不能选。提交和实际发布前服务端还会各核对一次。 */
function isExpired(asset: AssetView, now: Date): boolean {
  return (
    asset.licenseType === "dated" &&
    asset.licenseValidUntil !== null &&
    asset.licenseValidUntil.getTime() <= now.getTime()
  );
}

/** 许可一句话说明：长期授权，或者许可用到哪一天。编辑器的素材区也用它。 */
export function licenseLabel(asset: AssetView): string {
  if (asset.licenseType === "long_term") return "长期授权";
  return asset.licenseValidUntil ? `许可至 ${formatDate(asset.licenseValidUntil)}` : "未登记有效期";
}

/** 上海时间的今天（YYYY-MM-DD），有效期填在这一天之前的算过期。 */
function shanghaiToday(): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Shanghai" }).format(new Date());
}

/** 文件转成 base64。大文件分段转，避免一次传入太多参数。 */
async function toBase64(file: File): Promise<string> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  let binary = "";
  const chunkSize = 0x8000;
  for (let index = 0; index < bytes.length; index += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(index, index + chunkSize));
  }
  return btoa(binary);
}

function Field({ label, htmlFor, children }: { label: string; htmlFor?: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-1">
      <Label htmlFor={htmlFor} className="text-[#284469]">
        {label}
      </Label>
      {children}
    </div>
  );
}

export function AssetPickerDialog({
  open,
  onOpenChange,
  assets,
  selectedIds,
  onApply,
  onUploaded,
}: AssetPickerDialogProps) {
  const [source, setSource] = useState<"library" | "upload">("library");
  const [draft, setDraft] = useState<string[]>([]);
  const [file, setFile] = useState<File | null>(null);
  const [licenseSource, setLicenseSource] = useState("");
  const [validUntil, setValidUntil] = useState("");
  const [longTerm, setLongTerm] = useState(false);
  const [stage, setStage] = useState<UploadStage>("form");
  /** 已经发出去的字节占比（0 到 100），上传处理中显示 */
  const [percent, setPercent] = useState(0);
  /** 留在表单里提示的问题 */
  const [error, setError] = useState<string | null>(null);
  const [failure, setFailure] = useState<UploadFailure | null>(null);
  // 同一份填写重试时沿用同一个幂等键；任何一项改了就换新的。
  const requestId = useRef(generateUuid());

  useEffect(() => {
    if (open) {
      setDraft(selectedIds);
      setSource("library");
      setStage("form");
      setError(null);
      setFailure(null);
    }
  }, [open, selectedIds]);

  const inUpload = source === "upload";
  const uploading = stage === "uploading";
  /** 上传处理中和校验失败时内容只读，要改先点“修改上传信息”。 */
  const locked = stage !== "form";
  // 原型里只有“既没填有效期也没勾长期许可”这一种在栏内标红；有效期已过去等别的许可问题只在本栏下面说明。
  const validityMissing = failure?.validityMissing === true;

  function toggle(id: string) {
    setDraft((current) => {
      if (current.includes(id)) return current.filter((value) => value !== id);
      if (current.length >= LIMITS.assetsPerVersion) {
        setError(`一篇稿件最多选择 ${LIMITS.assetsPerVersion} 个图片或视频素材`);
        return current;
      }
      setError(null);
      return [...current, id];
    });
  }

  function editUpload(change: () => void) {
    requestId.current = generateUuid();
    setError(null);
    change();
  }

  function backToLibrary() {
    setSource("library");
    setStage("form");
    setError(null);
    setFailure(null);
  }

  async function upload() {
    if (uploading) return;
    const problem = findUploadProblem({ file, licenseSource, longTerm, validUntil }, shanghaiToday());
    if (problem) {
      if (problem.license) {
        // 许可没登记好：按原型换成“图片许可校验失败”，点“修改上传信息”回来接着改，已选的文件都保留。
        setFailure({ message: problem.message, validityMissing: !longTerm && !validUntil });
        setStage("failed");
      } else {
        setError(problem.message);
      }
      return;
    }
    if (!file) return;
    setStage("uploading");
    setPercent(0);
    setError(null);
    setFailure(null);
    try {
      const uploaded = await apiWithProgress<Jsonified<AssetView> & { storageKey: string }>(
        "/api/v1/assets",
        {
          requestId: requestId.current,
          fileName: file.name,
          mimeType: file.type,
          dataBase64: await toBase64(file),
          licenseSource: licenseSource.trim(),
          longTerm,
          ...(longTerm || !validUntil ? {} : { licenseValidUntil: validUntil }),
        },
        (fraction) => setPercent(Math.round(fraction * 100)),
      );
      const asset: AssetView = {
        ...uploaded,
        licenseValidUntil: uploaded.licenseValidUntil ? new Date(uploaded.licenseValidUntil) : null,
      };
      onUploaded(asset);
      onApply([...draft, asset.id].slice(0, LIMITS.assetsPerVersion));
      onOpenChange(false);
      setStage("form");
      // 这次上传已经用掉，下次从空白开始。
      setFile(null);
      setLicenseSource("");
      setValidUntil("");
      setLongTerm(false);
    } catch (cause) {
      if (cause instanceof ApiError && cause.code === "LICENSE_INVALID") {
        // 没通过服务端的许可核对（比如填的有效期刚好过期）：同样换成“图片许可校验失败”。
        setFailure({ message: cause.message, validityMissing: false });
        setStage("failed");
        return;
      }
      // 网络断了、文件内容和格式不符等：留在表单里说明原因，已选的文件和填写的内容都保留，改一改就能重试。
      setStage("form");
      setError(errorMessage(cause));
    }
  }

  const now = new Date();

  return (
    <AppDialog
      open={open}
      onOpenChange={(next) => {
        // 上传进行中不能关：关掉就看不到结果了。
        if (!uploading) onOpenChange(next);
      }}
      title={inUpload ? uploadTitle(stage) : "选择或上传授权图片 / 视频"}
      description={
        inUpload ? "替换或新增当前稿件的图片或已有成片视频。已填写的正文及发布设置保留。" : undefined
      }
      titleClassName={inUpload ? TITLE_CLASS_NAME : undefined}
      hideClose={inUpload}
      size="lg"
      footerLeft={
        inUpload ? (
          <Button variant="outline" onClick={backToLibrary} disabled={uploading}>
            返回素材库
          </Button>
        ) : (
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            取消
          </Button>
        )
      }
      footer={
        inUpload ? (
          uploading ? (
            <Button disabled>上传及校验中…</Button>
          ) : stage === "failed" ? (
            <Button
              onClick={() => {
                setStage("form");
                setFailure(null);
              }}
            >
              修改上传信息
            </Button>
          ) : (
            <Button onClick={upload}>上传并选用</Button>
          )
        ) : (
          <Button
            onClick={() => {
              onApply(draft);
              onOpenChange(false);
            }}
          >
            选用素材
          </Button>
        )
      }
    >
      {!inUpload ? (
        <div className="flex flex-col gap-1">
          <Label htmlFor="asset-source">素材来源</Label>
          <Select
            id="asset-source"
            value={source}
            onChange={(event) => setSource(event.target.value as "library" | "upload")}
            aria-label="素材来源"
          >
            <option value="library">选用素材库图片 / 视频</option>
            <option value="upload">上传已获授权的图片 / 已有视频（MP4 / WebM / MOV）</option>
          </Select>
        </div>
      ) : null}

      {!inUpload ? (
        assets.length === 0 ? (
          <p className="py-6 text-center text-muted-foreground">素材库暂时没有可选的图片或视频。</p>
        ) : (
          <ul className="grid grid-cols-3 gap-3 sm:grid-cols-4">
            {assets.map((asset) => {
              const checked = draft.includes(asset.id);
              const expired = isExpired(asset, now);
              const isVideo = asset.kind === "video" || isVideoMimeType(asset.mimeType);
              return (
                <li key={asset.id}>
                  <button
                    type="button"
                    onClick={() => toggle(asset.id)}
                    disabled={expired}
                    aria-pressed={checked}
                    title={`${asset.licenseSource} · ${licenseLabel(asset)}`}
                    className={`w-full overflow-hidden rounded-lg border-2 bg-white text-left transition-colors disabled:cursor-not-allowed ${
                      checked ? "border-primary" : "border-border hover:border-[#9DBCE3]"
                    }`}
                  >
                    <span className="relative block aspect-square bg-[#E9F2FF]">
                      {isVideo ? (
                        <>
                          <video
                            src={asset.url}
                            muted
                            playsInline
                            preload="metadata"
                            className="size-full bg-black object-cover"
                          />
                          <span className="absolute top-1.5 right-1.5 rounded bg-black/75 px-1.5 py-0.5 text-[10px] font-medium text-white">
                            视频
                          </span>
                        </>
                      ) : (
                        /* biome-ignore lint/performance/noImgElement: 素材图来自本站，尺寸不固定 */
                        <img src={asset.url} alt="" className="size-full object-cover" />
                      )}
                    </span>
                    <span className="block px-2 py-1.5 text-xs text-muted-foreground">
                      <span className="block truncate text-foreground">{asset.licenseSource}</span>
                      {expired ? "许可已过期" : checked ? "已选用" : licenseLabel(asset)}
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        )
      ) : (
        <>
          <Field label="图片或视频文件（图片 ≤ 8MB；MP4/WebM/MOV 视频 ≤ 64MB）" htmlFor="asset-file">
            {/* 原生文件框不好看，用一层浅色框包起来：整个框都能点，键盘聚焦时框加一圈提示。 */}
            <span
              className={`relative block rounded-md border bg-[#F7FAFF] has-[:focus-visible]:ring-3 has-[:focus-visible]:ring-ring/50 ${
                locked ? "border-input" : "cursor-pointer border-input hover:border-[#9DBCE3]"
              }`}
            >
              {locked ? (
                <span className="block px-3 py-2.5 text-muted-foreground">
                  {file?.name ?? "未选择任何文件"}
                </span>
              ) : (
                <>
                  <span className="flex items-center gap-4 px-3 py-2.5">
                    <span className="text-foreground">选择文件</span>
                    <span className="truncate text-muted-foreground">{file?.name ?? "未选择任何文件"}</span>
                  </span>
                  <input
                    id="asset-file"
                    type="file"
                    accept={assetMimeTypes.join(",")}
                    onChange={(event) => editUpload(() => setFile(event.target.files?.[0] ?? null))}
                    className="absolute inset-0 cursor-pointer opacity-0"
                  />
                </>
              )}
            </span>
          </Field>

          <Field label="许可来源" htmlFor="asset-license">
            <Input
              id="asset-license"
              value={licenseSource}
              maxLength={100}
              disabled={locked}
              placeholder="例如：AIGUTTA 素材授权记录"
              onChange={(event) => editUpload(() => setLicenseSource(event.target.value))}
            />
          </Field>

          <Field label="有效期及用途">
            <div
              className={`flex flex-wrap items-center gap-x-4 gap-y-2 rounded-md border px-3 py-2 ${
                validityMissing ? "border-[#E3A9A4] text-[#BF2930]" : "border-input"
              }`}
            >
              {validityMissing ? (
                <span>有效期缺失</span>
              ) : (
                <Label className="font-normal">
                  <Checkbox
                    checked={longTerm}
                    disabled={locked}
                    onCheckedChange={(checked) => editUpload(() => setLongTerm(checked === true))}
                  />
                  长期许可
                </Label>
              )}
              {!longTerm && !validityMissing ? (
                <Input
                  type="date"
                  aria-label="许可有效期"
                  value={validUntil}
                  disabled={locked}
                  onChange={(event) => editUpload(() => setValidUntil(event.target.value))}
                  className="h-8 w-40 border-0 bg-transparent px-0"
                />
              ) : null}
              <span
                aria-hidden="true"
                className={`h-4 w-px ${validityMissing ? "bg-[#E3A9A4]" : "bg-border"}`}
              />
              <span>用途：{ASSET_PURPOSE}</span>
            </div>
          </Field>

          {uploading ? (
            <div role="status" className="flex flex-col gap-2 text-sm text-muted-foreground">
              <span>上传及校验中 {percent}%</span>
              <span className="block h-1.5 w-2/3 overflow-hidden rounded-full bg-[#DCE5F0]">
                <span
                  className="block h-full rounded-full bg-primary transition-[width] duration-150"
                  style={{ width: `${percent}%` }}
                />
              </span>
            </div>
          ) : null}

          {stage === "failed" && failure ? (
            <p role="alert" className="text-sm text-[#BF2930]">
              {failure.message}
            </p>
          ) : null}
        </>
      )}
      {/* 选图时“一篇稿件最多几张”、上传时的文件和格式问题，都在弹窗底部说明。 */}
      {error ? (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : null}
    </AppDialog>
  );
}
