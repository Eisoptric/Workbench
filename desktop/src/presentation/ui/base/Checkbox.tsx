import type { ReactNode } from "react";
import { Checkbox as CheckboxPrimitive } from "@base-ui/react/checkbox";
import { classes } from "./classes.js";

/** One of several things that can each be chosen. */
export function Checkbox({ className, ...props }: CheckboxPrimitive.Root.Props) {
  return (
    <CheckboxPrimitive.Root data-slot="checkbox" className={classes("relative flex size-4 shrink-0 cursor-pointer items-center justify-center rounded-[4px] border border-input bg-field text-primary-foreground transition-colors data-disabled:cursor-default data-disabled:opacity-50 data-checked:border-primary data-checked:bg-primary", className)} {...props}>
      <CheckboxPrimitive.Indicator className="grid place-content-center">
        <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M3.5 8.5l3 3 6-7" /></svg>
      </CheckboxPrimitive.Indicator>
    </CheckboxPrimitive.Root>
  );
}

/** A box to tick with the words it is about: the whole line can be pressed, and is as wide as its words. */
export function CheckboxField({ children, className, ...props }: Omit<CheckboxPrimitive.Root.Props, "className"> & { className?: string; children: ReactNode }) {
  return (
    <label className={classes("flex w-fit max-w-full cursor-pointer items-start gap-2 text-sm text-foreground has-data-disabled:cursor-default has-data-disabled:text-muted-foreground", className)}>
      <Checkbox className="mt-[2px]" {...props} />
      <span className="min-w-0">{children}</span>
    </label>
  );
}
