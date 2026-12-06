import type { Ref, TextareaHTMLAttributes } from "react";








const BASE_CLASS = [
  "agent-dock-composer-input",
  "w-full",
  "min-w-0",
  "resize-none",
  "border-0",
  "bg-transparent",
  "py-0",
  "text-[14px]",
  "font-normal",
  "text-foreground/85",
  "outline-none",
  "placeholder:text-muted-foreground/45",
].join(" ");

export function ComposerTextarea({
  className = "",
  ref,
  ...props
}: TextareaHTMLAttributes<HTMLTextAreaElement> & { ref?: Ref<HTMLTextAreaElement> }) {
  return <textarea {...props} ref={ref} className={`${BASE_CLASS} ${className}`.trimEnd()} />;
}
