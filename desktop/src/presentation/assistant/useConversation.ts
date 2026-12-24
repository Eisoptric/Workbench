import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ChatUpdates } from "../../application/chat-updates.js";
import { coalesce, pollWithStatus } from "../../application/refresh.js";
import { desktop } from "../../application/desktop.js";
import { isBusy, upsertRun } from "../../domain/conversation.js";
import type { Run, RunMode } from "../../domain/model.js";
import { messageOf } from "../ui/Parts.js";

/** One chat's turns, kept current from the runtime: the run's own stream while it lasts, and the chat on every change. */
export function useConversation(agentId: string | null, threadId: string | null, notify: (message: string) => void) {
  // A new visit to the same chat also has a new identity. Old requests cannot publish into it.
  const visit = useMemo(() => ({ agentId, threadId, updates: new ChatUpdates() }), [agentId, threadId]);
  const current = useRef(visit);
  current.current = visit;
  const [snapshot, setSnapshot] = useState<{ visit: typeof visit; runs: Run[] }>({ visit, runs: [] });
  const runs = snapshot.visit === visit ? snapshot.runs : [];

  const publish = useCallback((target: typeof visit, run: Run) => {
    if (current.current !== target) return;
    target.updates.changed();
    setSnapshot((last) => ({ visit: target, runs: upsertRun(last.visit === target ? last.runs : [], run) }));
  }, []);

  const pull = useMemo(() => coalesce(async () => {
    if (!visit.agentId || !visit.threadId || visit !== current.current) return;
    const { agentId, threadId } = visit;
    try {
      await visit.updates.pull(() => desktop.catalog.messages(agentId, threadId), (messages) => {
        if (current.current === visit) setSnapshot({ visit, runs: messages });
      });
    } catch {
      // Kept as they are until the runtime answers.
    }
  }), [visit]);

  useEffect(() => {
    if (!agentId || !threadId) return;
    void pull();
    const stopPolling = pollWithStatus(desktop.live, pull);
    const stop = desktop.live.onChange((change) => {
      if (change.other || change.runs.some((run) => run.threadId === threadId)) void pull();
    });
    return () => {
      visit.updates.close();
      stopPolling();
      stop();
    };
  }, [agentId, pull, threadId, visit]);

  /** Sends a message to this chat, or to `into`, a chat just made for it that this hook has not switched to yet. */
  const send = useCallback(
    async (input: string, mode: RunMode, into?: string) => {
      const target = into ?? threadId;
      if (!agentId || !target) return false;
      try {
        const started = await desktop.runs.start(agentId, input, target, { mode });
        const active = current.current;
        if (active !== visit && (!into || active.agentId !== agentId || active.threadId !== into)) return false;
        if (active.threadId === target) publish(active, started);
        return true;
      } catch (error) {
        notify(messageOf(error));
        return false;
      }
    },
    [agentId, notify, threadId, visit, publish],
  );

  const stop = useCallback(
    async (run: Run) => {
      try {
        const stopped = await desktop.runs.stop(run.id);
        publish(visit, stopped);
      } catch (error) {
        notify(messageOf(error));
      }
    },
    [notify, visit, publish],
  );

  // A run already going when this opens still streams.
  const latest = runs.at(-1);
  const latestId = isBusy(latest) ? latest?.id : undefined;
  useEffect(() => {
    visit.updates.watch(latestId, (id, signal) => desktop.live.watchRun(id, (run) => {
      if (!signal.aborted) publish(visit, run);
    }, signal));
  }, [latestId, snapshot, visit, publish]);

  return { runs, busy: isBusy(latest) || latest?.status === "waiting_approval", latest, send, stop, pull };
}
