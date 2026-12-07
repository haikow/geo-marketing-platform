// 白底卡片。带 title 时是一张分区卡（左上角 18 号标题），例如“稿件内容”“任务状态”；
// 不带 title 时只是一块容器，例如列表页的筛选栏和表格。
import { cn } from "cn";
import type { ReactNode } from "react";

interface PanelProps {
  title?: ReactNode;
  /** 标题是自定义节点时，用它给分区一个可读的名字 */
  label?: string;
  /** 标题右侧的补充内容，例如状态标签 */
  extra?: ReactNode;
  /** 标题下的一行说明 */
  description?: ReactNode;
  className?: string;
  bodyClassName?: string;
  children?: ReactNode;
}

export function Panel({ title, label, extra, description, className, bodyClassName, children }: PanelProps) {
  const name = label ?? (typeof title === "string" ? title : undefined);
  return (
    <section
      className={cn("rounded-lg border border-border bg-card text-foreground", className)}
      {...(name ? { "aria-label": name } : {})}
    >
      {title ? (
        <div className="flex flex-wrap items-center justify-between gap-2 px-5 pt-4 pb-2">
          <h2 className="text-lg leading-snug font-bold">{title}</h2>
          {extra}
        </div>
      ) : null}
      {description ? <p className="px-5 pb-2 text-sm text-muted-foreground">{description}</p> : null}
      <div className={cn("px-5 pb-5", !title && "py-4", bodyClassName)}>{children}</div>
    </section>
  );
}
