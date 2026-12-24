import type { ComponentProps, ReactNode } from "react";
import type { PermissionEffect } from "../../domain/model";
import { classes } from "../ui/base/classes.js";
import { Segmented } from "../ui/base/Segmented.js";

/** A group of settings under its name, with a word about all of it, or what to do with it, at the end of that line. */
export function Section(props: { title: ReactNode; end?: ReactNode; children: ReactNode }) {
  return (
    <section className="min-w-0">
      <div className="mb-2 flex flex-wrap items-baseline justify-between gap-x-6 gap-y-0.5">
        <h3 className="text-sm font-semibold">{props.title}</h3>
        {props.end ? <div className="text-xs text-muted-foreground">{props.end}</div> : null}
      </div>
      {props.children}
    </section>
  );
}

/** The flat card a group's rows stand in. */
export function SettingsCard({ className, ...props }: ComponentProps<"div">) {
  return <div className={classes("rounded-lg bg-card px-4.5", className)} {...props} />;
}

/** One setting: its words on the left, what changes it on the right edge, a hairline between two. Stacked, its parts stand under each other. */
export function SettingsRow({ stacked, className, ...props }: ComponentProps<"div"> & { stacked?: boolean }) {
  return (
    <div
      className={classes(
        "flex py-3.5 not-first:border-t not-first:border-border",
        stacked ? "flex-col gap-2.5" : "flex-wrap items-center gap-x-5 gap-y-2.5 [&>:not([data-slot=row-text],:only-child)]:ml-auto [&>:not([data-slot=row-text])]:max-w-full [&>:not([data-slot=row-text])]:shrink-0",
        className,
      )}
      {...props}
    />
  );
}

/** The words of a setting: its name and what it does. */
export function RowText({ className, ...props }: ComponentProps<"div">) {
  return <div data-slot="row-text" className={classes("flex min-w-0 flex-[1_1_220px] flex-col gap-0.5", className)} {...props} />;
}

/** A setting's name. */
export function RowLabel({ className, ...props }: ComponentProps<"span">) {
  return <span className={classes("text-sm font-medium text-foreground [overflow-wrap:anywhere]", className)} {...props} />;
}

/** What a setting does, in lines short enough to read. */
export function RowDescription({ className, ...props }: ComponentProps<"span">) {
  return <span className={classes("max-w-[34rem] text-xs text-pretty text-muted-foreground [overflow-wrap:anywhere]", className)} {...props} />;
}

/** The buttons beside a setting. */
export function RowActions({ className, ...props }: ComponentProps<"div">) {
  return <div className={classes("flex shrink-0 flex-wrap items-center gap-2", className)} {...props} />;
}

/** Why a setting could not be changed, under the row it is about. */
export function RowError({ className, ...props }: ComponentProps<"p">) {
  return <p className={classes("pb-3.5 text-xs text-destructive", className)} {...props} />;
}

/** A button of words alone at the end of a row: its last letter stands on the edge the other controls end at. */
export const ROW_END = "-mr-2.75";

/** Taking something away: quiet until it is pointed at. */
export const REMOVE = "text-muted-foreground enabled:hover:bg-(--off-bg) enabled:hover:text-destructive";

/** How something stands, as a dot and a word. Only what wants something from the person has a color of its own. */
export function Status(props: { state: "good" | "idle" | "wait"; children: ReactNode }) {
  return (
    <span className={classes("inline-flex items-center gap-1.5 text-xs whitespace-nowrap", props.state === "wait" ? "text-wait" : "text-muted-foreground")}>
      <span className={classes("size-1.5 flex-none rounded-full", props.state === "good" ? "bg-good" : props.state === "wait" ? "bg-wait" : "bg-(--subtle)")} aria-hidden="true" />
      {props.children}
    </span>
  );
}

/** A word in the text that does something when clicked. */
export function LinkButton({ className, ...props }: ComponentProps<"button">) {
  return <button type="button" className={classes("cursor-pointer border-0 bg-transparent p-0 font-[inherit] text-primary underline underline-offset-2", className)} {...props} />;
}

/** One of a few values, side by side, of which exactly one is chosen. Each is as wide as its own word asks. */
export function Pills<T extends string>(props: { label: string; value: string | undefined; options: readonly (readonly [T, string, ReactNode?])[]; onChoose: (value: T) => void }) {
  return (
    <Segmented
      exclusive
      label={props.label}
      value={props.value as T | undefined}
      options={props.options.map(([value, label, icon]) => ({ value, label, icon }))}
      onChoose={props.onChoose}
      className="*:min-w-16 *:flex-auto [&_svg]:size-3.5 [&_svg]:shrink-0"
    />
  );
}

/** A command to read, or to copy into a terminal. */
export function CommandText({ className, ...props }: ComponentProps<"code">) {
  return <code className={classes("block min-w-0 rounded-md bg-muted px-3 py-2 text-xs whitespace-pre-wrap text-foreground [overflow-wrap:anywhere]", className)} {...props} />;
}

/** The columns a rule or a hook is set in, one to a line, which the fields that add another share. */
export const RULE_COLUMNS = "grid items-center gap-x-2";

/** A list of rules or hooks. */
export function RuleList({ className, ...props }: ComponentProps<"ul">) {
  return <ul className={classes("m-0 list-none p-0", className)} {...props} />;
}

/** One rule or hook, on the columns of its list. */
export function RuleItem({ className, ...props }: ComponentProps<"li">) {
  return <li className={classes(RULE_COLUMNS, "min-h-8 text-xs", className)} {...props} />;
}

/** What each effect of a rule is colored as: it lets a call through, stops to ask, or refuses. */
const EFFECT_DOTS: Record<PermissionEffect, string> = { allow: "bg-good", ask: "bg-wait", deny: "bg-destructive" };

/** What a rule does, as a dot and its word. */
export function RuleEffect(props: { effect: PermissionEffect; children: ReactNode }) {
  return (
    <span className="inline-flex items-center gap-1.5 font-medium">
      <span className={classes("size-1.5 flex-none rounded-full", EFFECT_DOTS[props.effect])} aria-hidden="true" />
      {props.children}
    </span>
  );
}

/** The tool or the pattern of a rule, in code. */
export function RuleCode({ className, ...props }: ComponentProps<"code">) {
  return <code className={classes("min-w-0 text-xs [overflow-wrap:anywhere]", className)} {...props} />;
}

/** The hint under a form's fields. */
export function FormHint({ className, ...props }: ComponentProps<"p">) {
  return <p className={classes("max-w-[38rem] text-xs text-pretty text-muted-foreground", className)} {...props} />;
}

/** A table on the page itself: a hairline under each row and nothing else around it. */
export const TABLE =
  "w-full text-xs tabular-nums [&_:is(th,td)]:border-b [&_:is(th,td)]:border-border [&_:is(th,td)]:py-2 [&_:is(th,td)]:pr-4 [&_:is(th,td)]:pl-0 [&_:is(th,td)]:text-left [&_:is(th,td)]:align-baseline [&_:is(th,td):last-child]:pr-0 [&_th]:font-medium [&_th]:whitespace-nowrap [&_th]:text-muted-foreground";
