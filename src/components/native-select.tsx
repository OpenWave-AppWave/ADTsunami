import { cn } from "cn";
import type { ComponentProps } from "react";

/** Native select styled like Input, with its own chevron: keyboard, mobile pickers and screen readers come from the browser. */
export function NativeSelect({ className, ...props }: ComponentProps<"select">) {
  return (
    <select
      className={cn(
        "select-chevron h-9 max-w-full min-w-0 cursor-pointer appearance-none truncate rounded-md border border-input bg-field py-0 pr-9 pl-3 text-sm shadow-xs outline-none transition-[border-color,background-color,box-shadow] duration-120",
        "hover:border-ring/60 focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50",
        className,
      )}
      {...props}
    />
  );
}
