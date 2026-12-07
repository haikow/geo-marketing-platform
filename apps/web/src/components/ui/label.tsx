"use client";

import { cn } from "cn";
import type * as React from "react";

function Label({ className, ...props }: React.ComponentProps<"label">) {
  return (
    // 调用方用 htmlFor 或把输入框包在里面来建立关联；属性在这里原样透传，静态分析看不到。
    // biome-ignore lint/a11y/noLabelWithoutControl: 关联由调用方通过透传的 htmlFor 建立
    <label
      data-slot="label"
      className={cn(
        "flex items-center gap-2 text-sm leading-none font-medium select-none group-data-[disabled=true]:pointer-events-none group-data-[disabled=true]:opacity-50 peer-disabled:cursor-not-allowed peer-disabled:opacity-50",
        className,
      )}
      {...props}
    />
  );
}

export { Label };
