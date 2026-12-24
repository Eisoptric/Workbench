/** The IME owns navigation and Enter until it commits the text. WebKit may only report 229. */
export function commandKey(event: { key: string; isComposing: boolean; keyCode: number }, index: number, count: number) {
  if (!count || event.isComposing || event.keyCode === 229) return null;
  const current = Math.min(index, count - 1);
  if (event.key === "ArrowDown") return Math.min(current + 1, count - 1);
  if (event.key === "ArrowUp") return Math.max(current - 1, 0);
  if (event.key === "Enter") return "choose";
  return null;
}
