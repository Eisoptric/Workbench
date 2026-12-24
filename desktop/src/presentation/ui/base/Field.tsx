import { Fragment, useId, type ReactNode } from "react";
import { t } from "../../../domain/i18n.js";
import { classes } from "./classes.js";
import { Select, SelectContent, SelectGroup, SelectItem, SelectSeparator, SelectTrigger } from "./Select.js";

/** A form's field: its name above what fills it in. */
export function Field(props: { label: ReactNode; hint?: ReactNode; className?: string; children: ReactNode }) {
  return (
    <label className={classes("flex min-w-0 flex-col gap-1.5 text-xs text-muted-foreground", props.className)}>
      {props.label}
      {props.children}
      {props.hint ? <span className="text-xs text-muted-foreground">{props.hint}</span> : null}
    </label>
  );
}

/** One value in a choice: what it is, and what it reads as. */
export interface ChoiceOption {
  value: string;
  label: string;
  disabled?: boolean;
  /** A line under the label in the list, saying what choosing it means. */
  hint?: string;
  /** The name of the group it is listed under. Options of one group sit next to each other. */
  group?: string;
  /** A line above it: it is an action, or otherwise not of a kind with the options before it. */
  separated?: boolean;
}

/** Options in runs by their group, in the order they come. */
function optionGroups(options: ChoiceOption[]): { name?: string; options: ChoiceOption[] }[] {
  const groups: { name?: string; options: ChoiceOption[] }[] = [];
  for (const option of options) {
    const last = groups.at(-1);
    if (last && last.name === option.group) last.options.push(option);
    else groups.push({ name: option.group, options: [option] });
  }
  return groups;
}

/**
 * One of several values, in place of a native select. Named by `label` above it, or by `ariaLabel` when something else on
 * the screen already says what it is. The name is tied to the trigger by id, since the list renders a hidden input too.
 */
export function Choice(props: { label?: ReactNode; ariaLabel?: string; value: string; options: ChoiceOption[]; placeholder?: string; disabled?: boolean; className?: string; triggerClassName?: string; onChange: (value: string) => void }) {
  const id = useId();
  const trigger = (
    <Select value={props.value || null} items={props.options} disabled={props.disabled} onValueChange={(value) => props.onChange(String(value ?? ""))}>
      <SelectTrigger aria-labelledby={props.label ? id : undefined} aria-label={props.ariaLabel} placeholder={props.placeholder ?? t("Choose")} className={classes("w-full", props.triggerClassName)} />
      {/* A list whose options explain themselves gets room for a sentence under each name, and for its check beside what fitted the trigger. */}
      <SelectContent className={props.options.some((option) => option.hint) ? "max-w-[max(24rem,calc(var(--anchor-width)+2.5rem))] min-w-[min(calc(var(--anchor-width)+2.5rem),var(--available-width))]" : undefined}>
        {props.options.length ? null : <p className="px-2 py-1.5 text-sm text-muted-foreground">{t("Nothing yet.")}</p>}
        {optionGroups(props.options).map((group, index) => {
          const items = group.options.map((option) => (
            <Fragment key={option.value}>
              {option.separated ? <SelectSeparator /> : null}
              <SelectItem value={option.value} disabled={option.disabled} hint={option.hint} className={option.hint ? "flex-col items-start gap-0.5" : undefined}>{option.label}</SelectItem>
            </Fragment>
          ));
          return group.name ? <SelectGroup key={group.name} label={group.name}>{items}</SelectGroup> : <div key={index}>{items}</div>;
        })}
      </SelectContent>
    </Select>
  );
  if (!props.label) return <div className={classes("min-w-0", props.className)}>{trigger}</div>;
  return (
    <div className={classes("flex min-w-0 flex-col gap-1.5 text-xs text-muted-foreground", props.className)}>
      <span id={id}>{props.label}</span>
      {trigger}
    </div>
  );
}
