import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import { commandKey } from "../../domain/command-keys.js";
import { t } from "../../domain/i18n.js";
import { Button } from "../ui/base/Button.js";
import { classes } from "../ui/base/classes.js";
import { Dialog, DialogContent } from "../ui/base/Dialog.js";
import { Input } from "../ui/base/Input.js";
import { SearchIcon } from "../ui/Icons.js";

export interface PaletteCommand {
  id: string;
  /** The heading it is listed under. Commands of one group sit next to each other. */
  group: string;
  label: string;
  /** Other words it is found by. */
  words?: string;
  hint?: string;
  run: () => void;
}

/** Everything the app can do, by typing. */
export function CommandPalette(props: { commands: PaletteCommand[]; onClose: () => void }) {
  const [query, setQuery] = useState("");
  const [index, setIndex] = useState(0);
  const active = useRef<HTMLLIElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const shown = useMemo(() => {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean);
    return props.commands.filter((command) => words.every((word) => `${command.group} ${command.label} ${command.words ?? ""}`.toLowerCase().includes(word)));
  }, [props.commands, query]);

  useEffect(() => {
    active.current?.scrollIntoView({ block: "nearest" });
  }, [index, query]);

  function choose(command?: PaletteCommand) {
    if (!command) return;
    props.onClose();
    command.run();
  }

  return (
    <Dialog open onOpenChange={(open) => { if (!open) props.onClose(); }}>
      <DialogContent aria-label={t("Commands")} initialFocus={input} className="top-[14vh] flex max-h-[min(60vh,480px)] w-[min(600px,calc(100vw-2rem))] max-w-none translate-y-0 flex-col gap-0 overflow-hidden p-0 sm:max-w-none">
        <div className="flex h-12 flex-none items-center gap-2.5 border-b border-foreground/10 px-4 text-muted-foreground">
          <SearchIcon />
          <Input
            spellCheck={false}
            autoCorrect="off"
            autoCapitalize="off"
            ref={input}
            className="h-full border-0 bg-transparent px-0 text-base text-foreground focus-visible:ring-0"
            value={query}
            placeholder={t("Type a command")}
            aria-label={t("Type a command")}
            onChange={(event) => { setQuery(event.target.value); setIndex(0); }}
            onKeyDown={(event) => {
              const action = commandKey(event.nativeEvent, index, shown.length);
              if (action === null) return;
              if (action === "choose") choose(shown[index]);
              else setIndex(action);
              event.preventDefault();
            }}
          />
        </div>
        <ul className="m-0 list-none overflow-auto p-1.5">
          {shown.map((command, position) => (
            <Fragment key={command.id}>
              {command.group === shown[position - 1]?.group ? null : <li className="px-2.5 pt-3 pb-1 text-xs font-medium text-muted-foreground first:pt-1">{command.group}</li>}
              <li ref={position === index ? active : undefined} className="scroll-mt-8 scroll-mb-1.5">
                <Button variant="ghost" className={classes("h-auto min-h-8 w-full justify-between gap-3 px-2.5 py-1 text-left font-normal", position === index ? "bg-muted" : "enabled:hover:bg-transparent")} onPointerMove={() => setIndex(position)} onClick={() => choose(command)}>
                  <span className="min-w-0 whitespace-normal [overflow-wrap:anywhere]">{command.label}</span>
                  {command.hint ? <span className="text-xs tracking-wide text-muted-foreground">{command.hint}</span> : null}
                </Button>
              </li>
            </Fragment>
          ))}
          {shown.length === 0 ? <li className="px-2.5 py-1.5 text-xs text-muted-foreground">{t("Nothing matches.")}</li> : null}
        </ul>
      </DialogContent>
    </Dialog>
  );
}
