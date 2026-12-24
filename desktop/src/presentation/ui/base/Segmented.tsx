import type { ReactNode } from "react";
import { classes } from "./classes.js";

/** The track a few choices stand in, and one of them, raised when it is the chosen one. Tabs wear the same. */
export const SEGMENTS = "inline-flex w-fit max-w-full items-center gap-0.5 rounded-[9px] bg-track p-[3px]";
export const SEGMENT =
  "inline-flex min-h-[26px] shrink-0 cursor-pointer items-center justify-center gap-1.5 rounded-sm border-0 bg-transparent px-2.5 text-xs font-medium whitespace-nowrap text-muted-foreground transition-colors hover:text-foreground disabled:cursor-default disabled:opacity-50";
export const SEGMENT_CHOSEN = "bg-raised text-foreground shadow-sm";

/** One of a few values, side by side. `value` may be one that is not among them: then none is chosen yet. */
export function Segmented<Value extends string>(props: {
  label: string;
  value?: Value | null;
  options: readonly { value: Value; label: ReactNode; icon?: ReactNode }[];
  onChoose: (value: Value) => void;
  className?: string;
  disabled?: boolean;
  /** Always exactly one of them, as a setting is: read aloud as one choice out of so many. */
  exclusive?: boolean;
  /** What the tour and the assistant call it. */
  tour?: string;
}) {
  return (
    <div role={props.exclusive ? "radiogroup" : "group"} aria-label={props.label} data-tour={props.tour} className={classes(SEGMENTS, props.className)}>
      {props.options.map((option) => (
        <button
          key={option.value}
          type="button"
          disabled={props.disabled}
          role={props.exclusive ? "radio" : undefined}
          aria-checked={props.exclusive ? option.value === props.value : undefined}
          aria-pressed={props.exclusive ? undefined : option.value === props.value}
          className={classes(SEGMENT, "flex-1", option.value === props.value && SEGMENT_CHOSEN)}
          onClick={() => props.onChoose(option.value)}
        >
          {option.icon}
          {option.label}
        </button>
      ))}
    </div>
  );
}
