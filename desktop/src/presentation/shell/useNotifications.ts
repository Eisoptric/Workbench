import { useEffect } from "react";
import { desktop } from "../../application/desktop.js";
import { t } from "../../domain/i18n.js";
import { missedText, noticeText } from "../../domain/workbench.js";
import type { Notify } from "../ui/Parts.js";

/** The last notice this window has seen, by id. */
const SEEN = "workbench-notice-seen";

/** Whether the person wants system notifications; Settings › General turns them off. */
const wanted = () => localStorage.getItem("workbench-notify") !== "off";

/**
 * While the window is in the background, shows each notice the runtime gives as a system notification: clicking it opens what
 * it is about. What ended before the window was there to hear of it is told in the window, once.
 */
export function useNotifications(tell: Notify): void {
  useEffect(() => {
    let asked = false;
    const askMissed = async () => {
      const seen = localStorage.getItem(SEEN);
      const missed = await desktop.live.notices(seen);
      localStorage.setItem(SEEN, missed.at(-1)?.id ?? seen ?? "");
      // The first time there is nothing to compare with: what is kept may be old.
      const text = seen === null ? "" : missedText(missed, t);
      if (text) tell(text, "good");
    };
    // Once the runtime answers, which the app starts beside this window.
    const stopAsking = desktop.live.onStatus((connected) => {
      if (!connected || asked) return;
      asked = true;
      void askMissed().catch(() => { asked = false; });
    });
    const stopListening = desktop.live.onNotice((notice) => {
      localStorage.setItem(SEEN, notice.id);
      const notify = window.workbenchDesktop?.notify;
      if (!notify || !wanted() || window.workbenchDesktop?.isFocused?.()) return;
      notify({
        ...noticeText(notice, t),
        agentId: notice.agentId,
        threadId: notice.threadId,
        projectId: notice.projectId ?? undefined,
        experimentId: notice.experimentId,
      });
    });
    return () => {
      stopAsking();
      stopListening();
    };
  }, [tell]);
}
