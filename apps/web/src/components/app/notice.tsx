// 提示条：浅色底加左侧色条。info 用于说明（如“使用产品事实 DEMO-1”），
// danger / warning 用于校验反馈，success 用于办完之后的结论。
import { cn } from "cn";
import type { ReactNode } from "react";

const TONES = {
  info: "border-l-[#1668DC] bg-[#EFF6FF] text-foreground",
  success: "border-l-[#146B49] bg-[#EDF7F1] text-[#246B4C]",
  warning: "border-l-[#B7791F] bg-[#FFF7E8] text-[#6F450D]",
  danger: "border-l-[#A42C25] bg-[#FFF1EF] text-[#9B3326]",
} as const;

export type NoticeTone = keyof typeof TONES;

export function Notice({
  tone = "info",
  className,
  children,
}: {
  tone?: NoticeTone;
  className?: string;
  children: ReactNode;
}) {
  return (
    <div
      role={tone === "danger" || tone === "warning" ? "alert" : "note"}
      className={cn(
        "rounded-r-md border-l-[3px] px-4 py-3 text-sm leading-relaxed break-words",
        TONES[tone],
        className,
      )}
    >
      {children}
    </div>
  );
}
