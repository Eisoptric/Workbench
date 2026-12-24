import type { ReactNode } from "react";
import { t } from "../../domain/i18n";

/** A page's one-line purpose, with the details a step away for when they are wanted. */
export function Explained(props: { summary: ReactNode; children: ReactNode }) {
  return (
    <div>
      <p className="max-w-[38rem] text-pretty">{props.summary}</p>
      <details className="mt-2 text-xs text-muted-foreground">
        <summary>{t("How it works")}</summary>
        <ul className="mt-2 mb-0 flex max-w-[38rem] flex-col gap-2 pl-5">{props.children}</ul>
      </details>
    </div>
  );
}
