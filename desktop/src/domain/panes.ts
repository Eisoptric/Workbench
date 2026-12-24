/** Leave the editor and the main review pane usable even when restoring a much larger window's layout. */
export function paneLimits(id: string, available: number, minimum: number, preferred: number) {
  const reserve = id === "lower" ? 148 : id === "assistant" ? 574 : id === "tasks" ? 420 : 380;
  const max = Math.max(0, Math.min(Math.floor(available * 0.7), Math.max(minimum, available - reserve)));
  const min = Math.min(max, minimum);
  return { min, max, size: Math.min(max, Math.max(min, preferred)) };
}
