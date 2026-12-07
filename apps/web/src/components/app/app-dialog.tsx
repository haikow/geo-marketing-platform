"use client";

// 弹窗：标题在左上，右上角是“关闭”；底部一栏浅色底，左边放“取消”，右边放主要操作。
// 各个流程的弹窗都从这里组装，保证位置和按钮习惯一致。

import { Dialog as DialogPrimitive } from "@base-ui/react/dialog";
import { cn } from "cn";
import type * as React from "react";
import { Button } from "@/components/ui/button";

const WIDTHS = { sm: "sm:max-w-[480px]", md: "sm:max-w-[640px]", lg: "sm:max-w-[728px]" } as const;

interface AppDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: React.ReactNode;
  /** 标题下的一行说明 */
  description?: React.ReactNode;
  children?: React.ReactNode;
  /** 底部靠右的操作，主按钮放最后一个 */
  footer?: React.ReactNode;
  /** 底部靠左的位置，一般是“取消” */
  footerLeft?: React.ReactNode;
  size?: keyof typeof WIDTHS;
  /** 提交进行中不能关掉时设为 false，避免关掉后看不到结果 */
  dismissible?: boolean;
  /** 原型里“修改创作想法”这类弹窗右上角没有“关闭”，只有底部的返回按钮 */
  hideClose?: boolean;
  /** 标题的额外样式：这类弹窗的标题是 21 号 */
  titleClassName?: string;
  className?: string;
}

export function AppDialog({
  open,
  onOpenChange,
  title,
  description,
  children,
  footer,
  footerLeft,
  size = "md",
  dismissible = true,
  hideClose = false,
  titleClassName,
  className,
}: AppDialogProps) {
  return (
    <DialogPrimitive.Root
      open={open}
      onOpenChange={(next) => {
        if (dismissible) onOpenChange(next);
      }}
    >
      <DialogPrimitive.Portal>
        <DialogPrimitive.Backdrop
          className={cn(
            "dialog-backdrop fixed inset-0 z-50 duration-100",
            "data-open:animate-in data-open:fade-in-0 data-closed:animate-out data-closed:fade-out-0",
          )}
        />
        <DialogPrimitive.Popup
          className={cn(
            "fixed top-1/2 left-1/2 z-50 flex w-[calc(100%-2rem)] max-w-[728px] max-h-[calc(100svh-2rem)] -translate-x-1/2 -translate-y-1/2 flex-col overflow-y-auto rounded-lg border border-[#CCD9E9] bg-white text-sm text-foreground shadow-xl outline-none duration-100",
            "data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95",
            WIDTHS[size],
            className,
          )}
        >
          <div className="flex items-start justify-between gap-4 px-5 pt-4 pb-2">
            <div className="min-w-0">
              <DialogPrimitive.Title className={cn("text-lg leading-snug font-bold", titleClassName)}>
                {title}
              </DialogPrimitive.Title>
              {description ? (
                <DialogPrimitive.Description className="mt-1 text-sm text-muted-foreground">
                  {description}
                </DialogPrimitive.Description>
              ) : null}
            </div>
            {dismissible && !hideClose ? (
              <DialogPrimitive.Close render={<Button variant="outline" size="sm" />}>
                关闭
              </DialogPrimitive.Close>
            ) : null}
          </div>
          {children ? <div className="flex flex-col gap-4 px-5 py-3">{children}</div> : null}
          {footer || footerLeft ? (
            <div className="mt-auto flex items-center justify-between gap-3 rounded-b-lg border-t border-[#E3EAF3] bg-[#F7FAFF] px-5 py-3">
              <div>{footerLeft}</div>
              <div className="flex flex-wrap items-center justify-end gap-3">{footer}</div>
            </div>
          ) : null}
        </DialogPrimitive.Popup>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}
