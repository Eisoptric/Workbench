/** Whoever opens a project when the example study is asked for: the app's frame, which has the list of projects. */
let opener: (() => void) | null = null;

/** Opens the example study, from wherever it is offered. */
export function openExampleStudy(): void {
  opener?.();
}

/** Takes requests for the example study until the returned function is called. */
export function onExampleStudy(open: () => void): () => void {
  opener = open;
  return () => {
    if (opener === open) opener = null;
  };
}
