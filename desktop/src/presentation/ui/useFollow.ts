import { useEffect, useRef } from "react";
import { isAtEnd } from "../../domain/follow.js";

/**
 * Keeps a scrolling pane at its end as its content grows, for as long as the person is reading the end. Scrolling up leaves them
 * where they are, and scrolling back down picks it up again. `key` names what is shown: a new one starts at its end.
 */
export function useFollow<Pane extends HTMLElement>(key: unknown) {
  const pane = useRef<Pane>(null);
  useEffect(() => {
    const element = pane.current;
    if (!element) return undefined;
    // Decided when the content or the pane changes, from how it stood before: a scroll event can arrive later than the change it
    // precedes, and a pane that changed its height (the message box under it grew) may have been moved along with it.
    let length = element.scrollHeight;
    let height = element.clientHeight;
    let top = element.scrollTop;
    const remember = () => {
      if (element.clientHeight === height) top = element.scrollTop;
    };
    const keepUp = () => {
      // Hidden, it says nothing about where the reader is.
      if (!element.clientHeight) return;
      const stood = element.clientHeight === height ? element.scrollTop : top;
      if (isAtEnd({ scrollTop: stood, clientHeight: height, scrollHeight: length })) element.scrollTop = element.scrollHeight;
      length = element.scrollHeight;
      height = element.clientHeight;
      top = element.scrollTop;
    };
    element.scrollTop = element.scrollHeight;
    top = element.scrollTop;
    element.addEventListener("scroll", remember, { passive: true });
    // Anything can make it longer: a new turn, a step opening, text arriving, or the pane itself changing size.
    const changes = new MutationObserver(keepUp);
    changes.observe(element, { childList: true, subtree: true, characterData: true, attributes: true });
    const resizes = new ResizeObserver(keepUp);
    resizes.observe(element);
    return () => {
      changes.disconnect();
      resizes.disconnect();
      element.removeEventListener("scroll", remember);
    };
  }, [key]);
  return pane;
}
