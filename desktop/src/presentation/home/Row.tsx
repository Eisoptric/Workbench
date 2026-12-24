import type { ComponentProps, ReactNode } from "react";
import { classes } from "../ui/base/classes.js";

/** One line of a list: its first part takes the room, and whatever follows (a state, a button) wraps beneath when narrow. */
export function Row({ className, ...props }: ComponentProps<"div">) {
  return <div className={classes("flex min-h-[calc(22px+2*var(--cell-y))] flex-wrap items-center gap-2 border-b border-border py-[calc(var(--cell-y)-3px)] *:first:min-w-0 *:first:flex-[1_1_220px] *:first:[overflow-wrap:anywhere]", className)} {...props} />;
}

/** A section's heading inside a Page, with what it leads to at the end of its line. The tour marks the whole line. */
export function Heading({ className, action, "data-tour": tour, ...props }: ComponentProps<"h2"> & { action?: ReactNode; "data-tour"?: string }) {
  return (
    <div className={classes("section-heading", className)} data-tour={tour}>
      <h2 {...props} />
      {action}
    </div>
  );
}

/** A small table that scrolls sideways when it does not fit; `label` names it. */
export function Table({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm [&_td]:border-t [&_td]:border-border [&_td]:p-2 [&_td]:align-baseline [&_td]:[overflow-wrap:anywhere] [&_th]:px-2 [&_th]:py-1.5 [&_th]:text-left [&_th]:font-medium [&_th]:whitespace-nowrap [&_th]:text-xs [&_:is(th,td):first-child]:pl-0 [&_:is(th,td):last-child]:pr-0 [&_th]:text-muted-foreground" aria-label={label}>
        {children}
      </table>
    </div>
  );
}
