/** Share a read in progress. Changes during that read need just one more pass, even after a failed read. */
export function coalesce(read: () => Promise<void>) {
  let pending: Promise<void> | undefined;
  let again = false;
  return () => {
    if (pending) {
      again = true;
      return pending;
    }
    pending = Promise.resolve().then(async () => {
      try {
        do {
          again = false;
          try {
            await read();
          } catch (error) {
            if (!again) throw error;
          }
        } while (again);
      } finally {
        pending = undefined;
      }
    });
    return pending;
  };
}

/** Keep the fallback fast only while the event stream is down. */
export function pollWithStatus(
  live: { onStatus: (listener: (connected: boolean) => void) => () => void },
  refresh: () => void,
  connectedDelay = 30_000,
) {
  let timer: ReturnType<typeof setInterval>;
  const stop = live.onStatus((connected) => {
    clearInterval(timer);
    timer = setInterval(refresh, connected ? connectedDelay : 2000);
  });
  return () => {
    stop();
    clearInterval(timer);
  };
}

/** Batch typing into one storage write. Navigation and page hide flush the latest buffer immediately. */
export function delayedWrite(write: () => void) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const flush = () => {
    if (timer === undefined) return;
    clearTimeout(timer);
    timer = undefined;
    write();
  };
  return {
    schedule() {
      clearTimeout(timer);
      timer = setTimeout(flush, 250);
    },
    flush,
  };
}
