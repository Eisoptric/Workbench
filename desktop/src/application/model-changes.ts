/** Signal successful changes only. Panels reload the catalog without sharing credentials. */
const changes = new EventTarget();
export function modelsChanged() {
  changes.dispatchEvent(new Event("models"));
}
export function onModelsChanged(listener: () => void) {
  changes.addEventListener("models", listener);
  return () => changes.removeEventListener("models", listener);
}
