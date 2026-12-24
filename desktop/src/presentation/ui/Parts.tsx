import type { ReactNode } from "react";
import { t } from "../../domain/i18n.js";
import { Tabs as TabsRoot, TabsList, TabsTrigger } from "./base/Tabs.js";

/** Says something in the strip over the page: what went wrong, or, as `good`, what was done. */
export type Notify = (message: string, tone?: "good" | "bad") => void;

/** A failure's message. */
export function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** What a screen shows while it reads, so that a slow read is not taken for an empty project. */
export function Loading() {
  return <p className="mt-3 text-sm text-muted-foreground" role="status">{t("Reading this project's records…")}</p>;
}

/** What a screen shows when there is nothing yet, and the next thing to do. Under a page's own title it is a section of that page. */
export function Empty(props: { mark?: string; title: string; inPage?: boolean; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className={props.inPage ? "mt-8 flex flex-col items-start gap-2.5 border-t border-border pt-7" : "flex flex-1 flex-col items-center justify-center gap-2.5 p-8 text-center"}>
      {props.mark ? <img src={props.mark} alt="" width="96" height="96" className="mb-4" /> : null}
      <h2 className={props.inPage ? "study-heading" : "page-heading"}>{props.title}</h2>
      {props.children ? <p className="max-w-md text-sm text-muted-foreground">{props.children}</p> : null}
      {props.action ? <div className="mt-3">{props.action}</div> : null}
    </div>
  );
}

/** A screen's scrolling page with its heading, marked with the screen's color. */
export function Page(props: { title: string; lead?: ReactNode; children: ReactNode }) {
  return (
    <div className="min-h-0 flex-1 overflow-y-auto [scrollbar-gutter:stable]">
      <div className="research-page flex flex-col">
        <h1 className="page-heading">{props.title}</h1>
        {props.lead ? <p className="page-lead mt-2 max-w-2xl text-muted-foreground">{props.lead}</p> : null}
        {props.children}
      </div>
    </div>
  );
}

/** A row of tabs; the panel under it belongs to the caller. Each tab shows its label, or its id when it has none. */
export function Tabs<T extends string>(props: { label: string; tabs: readonly T[]; labels?: Partial<Record<T, string>>; current: T; onChoose: (tab: T) => void; end?: ReactNode }) {
  return (
    <TabsRoot value={props.current} onValueChange={(tab) => props.onChoose(tab as T)} className="flex-row items-center gap-2">
      <TabsList aria-label={props.label}>
        {props.tabs.map((tab) => <TabsTrigger key={tab} value={tab}>{props.labels?.[tab] ?? tab}</TabsTrigger>)}
      </TabsList>
      {props.end}
    </TabsRoot>
  );
}
