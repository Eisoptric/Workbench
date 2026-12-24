import type { SampleItem } from "../domain/research.js";

/** Complete pages are immutable as a run appends lines. Only read the last, incomplete page again. */
export class SamplePages {
  private cursor = 0;
  private prefix = 0;
  private pending?: Promise<void>;
  items: SampleItem[] = [];
  next: number | null = null;

  /** Concurrent clicks share a page. A refresh that arrives during a read still checks the tail afterwards. */
  async read(load: (cursor: number) => Promise<{ items: SampleItem[]; next: number | null }>, more = false): Promise<void> {
    if (this.pending) {
      await this.pending;
      if (!more) await this.read(load);
      return;
    }
    if (more && this.next === null) return;
    if (!more && this.next !== null) return;
    const cursor = this.next ?? this.cursor;
    const prefix = more ? this.items.length : this.prefix;
    this.pending = load(cursor).then((page) => {
      this.items = this.items.slice(0, prefix).concat(page.items);
      this.next = page.next;
      this.cursor = cursor;
      this.prefix = prefix;
    }).finally(() => { this.pending = undefined; });
    await this.pending;
  }
}
