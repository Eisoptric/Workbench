import { useEffect, useState } from "react";
import { desktop } from "../../application/desktop.js";
import type { AgentBrowserFrame, AgentBrowserState } from "../../domain/model.js";
import { t } from "../../domain/i18n.js";
import { Button } from "../ui/base/Button.js";
import { classes } from "../ui/base/classes.js";
import { Input } from "../ui/base/Input.js";

/** The agent's browser as the runtime streams it: whether it is open and where, and its page's newest frame. Watched for as
 * long as the panel is shown, reconnecting when the runtime restarts. */
export function useAgentBrowser(): { state: AgentBrowserState | null; frame: AgentBrowserFrame | null } {
  const [state, setState] = useState<AgentBrowserState | null>(null);
  const [frame, setFrame] = useState<AgentBrowserFrame | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    void (async () => {
      while (!controller.signal.aborted) {
        try {
          await desktop.live.watchBrowser(
            (next) => {
              setState(next);
              if (!next.open) setFrame(null);
            },
            setFrame,
            controller.signal,
          );
        } catch {
          // The runtime is restarting, or this view is closing: tried again below unless it closed.
        }
        if (controller.signal.aborted) return;
        await new Promise((resolve) => setTimeout(resolve, 3000));
      }
    })();
    return () => controller.abort();
  }, []);
  return { state, frame };
}

/** The agent's browser, live and read-only: its address and its page with the cursor the agent moves, clicks and types
 * with. A window of Chrome or Safari that the agent drives is said to be where it is, with its page here when the runtime
 * sends one. */
export function AgentBrowserView(props: { state: AgentBrowserState | null; frame: AgentBrowserFrame | null; back: { label: string; onClick: () => void } }) {
  const { state, frame } = props;
  const url = frame?.url ?? state?.url ?? "";
  // The page fits the panel, or shows at its own size to be read, scrolling in the panel.
  const [actual, setActual] = useState(false);
  if (!state?.open) {
    return (
      <div className="m-auto flex max-w-[320px] flex-col items-center gap-3 p-4 text-center text-sm text-pretty text-muted-foreground">
        <p>{t("The assistant's browser is closed. When the assistant opens a page, it shows here live, with the cursor it points, clicks and types with.")}</p>
        <Button variant="outline" size="small" onClick={props.back.onClick}>{props.back.label}</Button>
      </div>
    );
  }
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex h-10 flex-none items-center gap-2.5 border-b border-border pr-2 pl-3">
        <span className="health-active flex-none text-xs before:animate-pulse">{t("Live")}</span>
        <Input
          readOnly
          className="h-7 flex-1 font-mono text-xs text-muted-foreground"
          aria-label={t("Address of the assistant's page")}
          value={url === "about:blank" ? "" : url}
          placeholder={t("Opening…")}
          title={url}
        />
        {frame ? (
          <Button variant="ghost" size="small" className="text-muted-foreground" aria-pressed={actual} onClick={() => setActual((current) => !current)}>
            {actual ? t("Fit") : t("Actual size")}
          </Button>
        ) : null}
      </div>
      <div className="flex min-h-0 flex-1 items-start justify-center overflow-auto p-3">
        {frame ? (
          <img
            className={classes("h-auto rounded-md ring-1 ring-border select-none", actual ? "max-w-none cursor-zoom-out" : "max-w-full cursor-zoom-in")}
            style={actual ? { width: frame.width } : undefined}
            onClick={() => setActual((current) => !current)}
            src={`data:image/${frame.format ?? "jpeg"};base64,${frame.data}`}
            alt={frame.title || t("The assistant's page")}
            draggable={false}
          />
        ) : (
          <p className="m-auto text-sm text-muted-foreground">
            {state.mode === "system" ? t("The assistant is browsing in a Chrome window.") : state.mode === "safari" ? t("The assistant is browsing in a Safari window.") : t("Waiting for the page…")}
          </p>
        )}
      </div>
      <p className="flex-none px-3 pb-2 text-xs text-muted-foreground">
        {t("You watch here; the assistant alone drives this browser. It has its own profile, without your logins.")}
      </p>
    </div>
  );
}
