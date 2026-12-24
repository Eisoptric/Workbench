import { useMemo, useEffect, useRef, useState } from "react";
import { coalesce } from "../../application/refresh.js";
import { desktop } from "../../application/desktop.js";
import { messageOf } from "./Parts.js";

/** Loads something when a screen opens and whenever research records change; what the runtime says is the truth. */
export function useRecords<T>(load: () => Promise<T>, notify: (message: string) => void) {
  const [value, setValue] = useState<T | null>(null);
  const [failed, setFailed] = useState(false);
  const latest = useRef(load);
  latest.current = load;
  const refresh = useMemo(() => coalesce(async () => {
    try {
      setValue(await latest.current());
      setFailed(false);
    } catch (error) {
      setFailed(true);
      notify(messageOf(error));
    }
  }), [notify]);
  useEffect(() => {
    void refresh();
    return desktop.live.onResearchChange(() => void refresh());
  }, [refresh]);
  return { value, refresh, failed };
}

type Collection = "questions" | "models" | "experiments" | "versions" | "findings" | "runs" | "hypotheses";
type Lists = { [K in Collection]: Awaited<ReturnType<typeof desktop.research[K]>>["items"] };

/** Each list has its own subscription and pending request. An update to runs leaves the
 * experiment drafts, versions and other lists alone. Screens are keyed by project. */
export function useResearchLists<K extends Collection>(projectId: string, names: readonly K[], notify: (message: string) => void) {
  const [lists, setLists] = useState<Partial<Lists>>({});
  const reads = useMemo(() => names.map((name) => ({
    name,
    read: coalesce(async () => {
      try {
        const { items } = await desktop.research[name](projectId);
        setLists((previous) => ({ ...previous, [name]: items }));
      } catch (error) {
        notify(messageOf(error));
      }
    }),
  })), [names, notify, projectId]);
  useEffect(() => {
    const stops = reads.map(({ name, read }) => {
      void read();
      return desktop.live.onResearchChange(read, name);
    });
    return () => stops.forEach((stop) => stop());
  }, [reads]);
  const refresh = async (...wanted: K[]) => {
    await Promise.all(reads.filter(({ name }) => !wanted.length || wanted.includes(name)).map(({ read }) => read()));
  };
  return { lists, refresh };
}
