import type { Run } from "../domain/model.js";

/** One visit to a thread. Late replies from the previous visit and snapshots older than a
 * streamed update cannot replace a newer turn. Only the latest busy turn needs a stream. */
export class ChatUpdates {
  private version = 0;
  private stream?: { id: string; controller: AbortController };

  changed() {
    this.version++;
  }

  async pull(read: () => Promise<Run[]>, accept: (items: Run[]) => void) {
    const version = this.version;
    const items = await read();
    if (version === this.version) accept(items);
  }

  watch(id: string | undefined, listen: (id: string, signal: AbortSignal) => Promise<void>) {
    if (this.stream?.id === id) return;
    this.stream?.controller.abort();
    this.stream = undefined;
    if (!id) return;
    const controller = new AbortController();
    this.stream = { id, controller };
    // The chat refresh covers an interrupted stream and can reconnect on the next snapshot.
    void listen(id, controller.signal).catch(() => {}).finally(() => {
      if (this.stream?.controller === controller) this.stream = undefined;
    });
  }

  close() {
    this.changed();
    this.stream?.controller.abort();
    this.stream = undefined;
  }
}
