import { useEffect } from "react";
import { desktop } from "../../application/desktop.js";
import { t } from "../../domain/i18n.js";
import { noticeText } from "../../domain/workbench.js";

/** Whether the person wants system notifications; Settings › General turns them off. */
const wanted = () => localStorage.getItem("workbench-notify") !== "off";

/** While the window is in the background, shows each notice the runtime gives as a system notification: clicking it opens what it is about. */
export function useNotifications(): void {
  useEffect(
    () =>
      desktop.live.onNotice((notice) => {
        const notify = window.workbenchDesktop?.notify;
        if (!notify || !wanted() || window.workbenchDesktop?.isFocused?.()) return;
        notify({
          ...noticeText(notice, t),
          agentId: notice.agentId,
          threadId: notice.threadId,
          projectId: notice.projectId ?? undefined,
          experimentId: notice.experimentId,
        });
      }),
    [],
  );
}
