import { useQuery } from "@tanstack/react-query";
import { desktop } from "../../application/desktop.js";
import { t } from "../../domain/i18n.js";
import { Button } from "../ui/base/Button.js";
import { messageOf } from "../ui/Parts.js";
import { RowDescription, RowLabel, RowText, SettingsCard, SettingsRow } from "./Parts";

/**
 * What the earlier interface set going and the runtime still does: nothing else shows it now, so it is listed here to
 * be turned off. Turning something off changes only that it runs; its record stays.
 */
export function OlderFeatures(props: { onError: (message: string) => void }) {
  const { onError } = props;
  const query = useQuery({
    queryKey: ["catalog", "watchedPullRequests"],
    queryFn: async () => {
      try {
        const agents = await desktop.catalog.listAgents();
        const threads = (await Promise.all(agents.map((agent) => desktop.catalog.listThreads(agent.id)))).flat();
        return threads.filter((thread) => thread.pullRequest?.watching);
      } catch (error) {
        onError(messageOf(error));
        throw error;
      }
    },
  });
  const watched = query.data ?? [];
  const loaded = query.isFetched;

  async function act(action: () => Promise<unknown>) {
    try {
      await action();
      await query.refetch();
    } catch (error) {
      onError(messageOf(error));
    }
  }

  return (
    <div className="flex flex-col gap-4">
      <p className="max-w-[38rem] text-pretty">{t("Pull request follow-up came from the earlier interface. The runtime keeps doing it until it is turned off here. It can use your models and your GitHub token.")}</p>
      {loaded ? (
        <SettingsCard>
          {watched.length === 0 ? <SettingsRow><RowDescription>{t("Nothing is still running.")}</RowDescription></SettingsRow> : null}
          {watched.map((thread) => (
            <SettingsRow key={thread.id}>
              <RowText>
                <RowLabel>{thread.title}</RowLabel>
                <RowDescription>{t("pull request")} <code>{thread.pullRequest?.url}</code></RowDescription>
              </RowText>
              <Button type="button" variant="outline" size="small" onClick={() => void act(() => desktop.catalog.watchPullRequest(thread.id, false))}>
                {t("Stop following")}
              </Button>
            </SettingsRow>
          ))}
        </SettingsCard>
      ) : null}
      {watched.length > 1 ? (
        <Button type="button" variant="outline" size="small" className="self-start" onClick={() => void act(() => Promise.all(watched.map((thread) => desktop.catalog.watchPullRequest(thread.id, false))))}>
          {t("Turn them all off")}
        </Button>
      ) : null}
    </div>
  );
}
