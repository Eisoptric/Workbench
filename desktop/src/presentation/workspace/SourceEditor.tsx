import { Fragment, useLayoutEffect, useRef, useState } from "react";
import { closeCompletion } from "@codemirror/autocomplete";
import { HighlightStyle, indentUnit, syntaxHighlighting } from "@codemirror/language";
import { gotoLine } from "@codemirror/search";
import { countColumn, EditorState } from "@codemirror/state";
import { diagnosticCount, openLintPanel } from "@codemirror/lint";
import { tags } from "@lezer/highlight";
import { EditorView } from "@codemirror/view";
import { createSourceState, sourceActionKeys, type EditorDocuments } from "../../infrastructure/code-editor.js";
import type { EditorLanguage } from "../../domain/code-languages.js";
import type { LanguageServices, LanguageBinding } from "../../application/language-services.js";
import type { LanguageStatus } from "../../domain/language-server.js";
import { t } from "../../domain/i18n.js";
import { Button } from "../ui/base/Button.js";
import { classes } from "../ui/base/classes.js";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "../ui/base/Dialog.js";
import { RefreshMark } from "../ui/Icons.js";

/** What the editor's keys do, one to a line, for the dialog that lists them. */
const EDITOR_KEYS: [keys: string, does: string][] = [
  ["Tab", t("Accept a completion, go to the next snippet field, or indent")],
  ["Shift+Tab", t("Go to the previous field, or outdent")],
  ["Ctrl+Space", t("Show suggestions")],
  ["Enter", t("Accept the suggestion")],
  ["Escape", t("Dismiss it; Tab then leaves the editor")],
  ["Ctrl/Cmd+S", t("Save")],
  ["Ctrl/Cmd+F", t("Find and replace")],
  ["Ctrl+G", t("Go to a line")],
  ["Ctrl/Cmd+/", t("Comment or uncomment")],
  ["Ctrl/Cmd+D", t("Select the next match")],
  ["Alt+↑/↓", t("Move the line")],
  ["Shift+Alt+↑/↓", t("Duplicate the line")],
  ["F12", t("Go to the definition")],
  [t("Hover"), t("Show the inferred type")],
  ["Ctrl/Cmd+Shift+Space", t("Show the function's signature")],
  ["Ctrl/Cmd+Shift+M", t("List the problems")],
];

/** What CodeMirror says in its own panels and marks, in the app's words. */
const EDITOR_WORDS = EditorState.phrases.of({
  Find: t("Find"),
  Replace: t("Replace with"),
  next: t("Find next"),
  previous: t("Find previous"),
  all: t("Select all"),
  "match case": t("Match case"),
  regexp: t("Regular expression"),
  "by word": t("Whole word"),
  replace: t("Replace"),
  "replace all": t("Replace all"),
  close: t("Close"),
  "Go to line": t("Go to line"),
  go: t("Go"),
  "Fold line": t("Fold"),
  "Unfold line": t("Unfold"),
  unfold: t("Unfold"),
  "folded code": t("Folded code"),
  Completions: t("Suggestions"),
  Diagnostics: t("Problems"),
  "No diagnostics": t("No problems"),
});

/** One of the app's drawings where CodeMirror puts a character: 14px, in the color behind the mask. */
const drawn = (mark: string) => ({ content: '""', display: "inline-block", width: "14px", height: "14px", "-webkit-mask": `var(${mark}) center / 14px no-repeat`, mask: `var(${mark}) center / 14px no-repeat` });

/** The editor stands flat on the page: line numbers beside the code and no column of their own. In a notebook's cell the
 * ground is the cell's (`--editor-ground`). The line being edited is marked only while it is, and the numbers stay opaque,
 * since long lines pass under them. */
const editorTheme = EditorView.theme({
  "&": { height: "100%", backgroundColor: "var(--editor-ground, var(--stage))", color: "var(--fg)", fontSize: "13px" },
  "&.cm-focused": { outline: "none" },
  ".cm-scroller": { overflow: "auto", fontFamily: "var(--font-mono)", lineHeight: "1.5" },
  ".cm-content": { caretColor: "var(--fg)", padding: "8px 0" },
  ".cm-line": { padding: "0 14px 0 8px" },
  ".cm-cursor": { borderLeftColor: "var(--fg)" },
  ".cm-gutters": { backgroundColor: "var(--editor-ground, var(--stage))", color: "var(--muted)", border: "none" },
  ".cm-lineNumbers .cm-gutterElement": { minWidth: "34px", padding: "0 2px 0 8px", fontVariantNumeric: "tabular-nums" },
  ".cm-foldGutter .cm-gutterElement": { display: "flex", alignItems: "center", justifyContent: "center", width: "14px", cursor: "pointer" },
  // CodeMirror's marks are characters; which of the two it is only stands in the title it gives them.
  ".cm-foldGutter span": { display: "flex", fontSize: "0" },
  ".cm-foldGutter span::before": { ...drawn("--chevron"), backgroundColor: "var(--subtle)" },
  [`.cm-foldGutter span[title="${t("Fold")}"]::before`]: { transform: "rotate(90deg)" },
  ".cm-foldGutter .cm-gutterElement:hover span::before": { backgroundColor: "var(--fg)" },
  ".cm-activeLine, .cm-activeLineGutter": { backgroundColor: "transparent" },
  "&.cm-focused .cm-activeLine": { backgroundColor: "var(--hover)" },
  "&.cm-focused .cm-activeLineGutter": { color: "var(--fg)" },
  "&.cm-focused .cm-matchingBracket, .cm-matchingBracket": { backgroundColor: "var(--focus)", outline: "none" },
  ".cm-foldPlaceholder": { backgroundColor: "var(--hover)", border: "none", color: "var(--muted)", padding: "0 6px" },
  ".cm-tooltip": { backgroundColor: "var(--elevated)", color: "var(--fg)", border: "1px solid var(--line)", borderRadius: "var(--radius)", boxShadow: "var(--shadow-float)" },
  ".cm-tooltip-autocomplete > ul": { fontFamily: "var(--font-mono)", fontSize: "12px", maxHeight: "240px", padding: "4px" },
  ".cm-tooltip.cm-tooltip-autocomplete > ul > li": { padding: "4px 8px", borderRadius: "var(--radius-small)", lineHeight: "1.4" },
  ".cm-tooltip.cm-tooltip-autocomplete > ul > li[aria-selected]": { backgroundColor: "var(--selected)", color: "var(--fg)" },
  ".cm-completionDetail": { color: "var(--muted)", marginLeft: "12px" },
  ".cm-completionMatchedText": { textDecoration: "none", fontWeight: "600" },
  ".cm-snippetField": { backgroundColor: "var(--focus)" },
  ".cm-panels": { backgroundColor: "var(--panel)", color: "var(--fg)", fontFamily: "var(--font-sans)" },
  ".cm-panels.cm-panels-top": { borderBottom: "1px solid var(--line)" },
  ".cm-panels.cm-panels-bottom": { borderTop: "1px solid var(--line)" },
  // Finding and going to a line: the app's fields and buttons in rows that wrap, replacing on a row of its own.
  ".cm-panel.cm-search, .cm-panels .cm-dialog": { display: "flex", flexWrap: "wrap", alignItems: "center", gap: "6px", padding: "8px 40px 8px 12px", fontSize: "12px" },
  ".cm-panel.cm-search::before": { content: '""', order: "1", flex: "1 0 100%" },
  ".cm-panel.cm-search [name^=replace]": { order: "2" },
  // As long as CodeMirror's own rule for their margins, which a shorter one loses to.
  ".cm-panel.cm-search :is(input, button, label)": { margin: "0" },
  ".cm-panel.cm-search label": { display: "inline-flex", alignItems: "center", gap: "8px", marginRight: "6px", fontSize: "12px" },
  ".cm-dialog form": { display: "flex", alignItems: "center", gap: "6px" },
  ".cm-dialog label": { display: "inline-flex", alignItems: "center", gap: "6px", fontSize: "12px", whiteSpace: "nowrap" },
  ".cm-panels .cm-textfield": { flex: "0 1 180px", minWidth: "0", height: "28px", padding: "0 8px", background: "var(--input)", color: "var(--fg)", border: "1px solid var(--line-strong)", borderRadius: "var(--radius)", fontSize: "12px" },
  ".cm-dialog .cm-textfield": { width: "90px" },
  ".cm-panels .cm-button": { height: "28px", padding: "0 10px", background: "none", color: "var(--fg)", border: "1px solid var(--line-strong)", borderRadius: "var(--radius)", fontSize: "12px" },
  ".cm-panels .cm-button:hover": { background: "var(--hover)" },
  ".cm-panel.cm-search [name=close], .cm-panels .cm-dialog-close": { position: "absolute", top: "10px", right: "10px", display: "grid", placeContent: "center", lineHeight: "0", width: "24px", height: "24px", padding: "0", border: "0", borderRadius: "var(--radius-small)", background: "none", fontSize: "0", cursor: "pointer" },
  ".cm-panel.cm-search [name=close]:hover, .cm-panels .cm-dialog-close:hover": { background: "var(--hover)" },
  ".cm-panel.cm-search [name=close]::before, .cm-panels .cm-dialog-close::before": { ...drawn("--cross"), backgroundColor: "var(--muted)" },
  ".cm-searchMatch": { backgroundColor: "var(--wait-bg)" },
  ".cm-searchMatch-selected": { backgroundColor: "var(--focus)" },
  // As long as CodeMirror's own rule for it: a shorter one loses to that, and its pale violet hides light text.
  "&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection": { backgroundColor: "var(--term-selection)" },
});

/** Code's colors, from the theme's own, so that they read in both light and dark. */
const codeColors = HighlightStyle.define([
  { tag: [tags.keyword, tags.modifier, tags.operatorKeyword, tags.controlKeyword], color: "var(--code-keyword)" },
  { tag: [tags.string, tags.special(tags.string)], color: "var(--code-string)" },
  { tag: [tags.number, tags.bool, tags.null], color: "var(--code-number)" },
  { tag: [tags.comment, tags.lineComment, tags.blockComment], color: "var(--muted)", fontStyle: "italic" },
  { tag: [tags.function(tags.variableName), tags.function(tags.propertyName), tags.definition(tags.variableName)], color: "var(--code-function)" },
  { tag: [tags.className, tags.typeName, tags.namespace], color: "var(--code-type)" },
  { tag: tags.meta, color: "var(--code-type)" },
  // Every line has them, and none of them is what the line says.
  { tag: tags.bracket, color: "var(--muted)" },
  { tag: tags.invalid, color: "var(--off)", textDecoration: "underline wavy" },
]);

/** One thing the line under the editor says, and one that can be pressed: tall enough to hit, and quiet until pointed at. */
const STATUS = "px-1.5";
const STATUS_BUTTON = "flex min-h-6 cursor-pointer items-center gap-1.5 rounded-sm px-1.5 hover:bg-muted hover:text-foreground focus-visible:-outline-offset-2";

/** A source file's language, shown without translating names of programming languages. */
const languageNames: Record<EditorLanguage, string> = { python: "Python", javascript: "JavaScript", jsx: "JavaScript JSX", typescript: "TypeScript", tsx: "TypeScript JSX", json: "JSON", rust: "Rust", markdown: "Markdown", shell: "Shell", yaml: "YAML", toml: "TOML", tex: "TeX", lean: "Lean", plain: "Text" };

/** Position and file conventions shown below a full editor, without announcing every keystroke. */
function positionOf(state: EditorState) {
  const range = state.selection.main;
  const line = state.doc.lineAt(range.head);
  return { line: line.number, column: countColumn(line.text.slice(0, range.head - line.from), state.tabSize) + 1, selected: range.to - range.from, unit: state.facet(indentUnit), tabSize: state.tabSize, eol: state.lineBreak === "\r\n" ? "CRLF" : "LF", problems: diagnosticCount(state) };
}

/** A source editor; an optional workspace cache preserves each tab's history, cursor and scroll position. */
export function SourceEditor(props: {
  documentKey: string;
  initialContent: string;
  jump?: { line: number };
  onLine?: (line: number) => void;
  language: EditorLanguage;
  documents?: EditorDocuments;
  cacheKey?: string;
  languageServices?: LanguageServices;
  path?: string;
  draft?: boolean;
  onConfigureLanguageServer?: () => void;
  onChange: (content: string) => void;
  onSave: () => void;
  /** The selected text and the line it starts on, or nothing. */
  onSelection?: (selection: { text: string; line: number } | null) => void;
  /** Shift-Enter does this, where the code can be run from the editor. */
  onRun?: () => void;
  /** What assistive technology calls the editor. */
  label?: string;
  /** Grows with its text, for a notebook's cell, rather than filling its pane. */
  fit?: boolean;
  /** Shown and searched, never changed: an installed package's file. */
  readOnly?: boolean;
}) {
  const host = useRef<HTMLDivElement>(null);
  const editor = useRef<EditorView | null>(null);
  const [position, setPosition] = useState({ line: 1, column: 1, selected: 0, unit: "    ", tabSize: 4, eol: "LF", problems: 0 });
  const [languageStatus, setLanguageStatus] = useState<LanguageStatus | null>(null);
  const languageBinding = useRef<LanguageBinding | null>(null);
  const [help, setHelp] = useState(false);
  const handlers = useRef({ onLine: props.onLine, onChange: props.onChange, onSave: props.onSave, onSelection: props.onSelection, onRun: props.onRun });
  handlers.current = { onLine: props.onLine, onChange: props.onChange, onSave: props.onSave, onSelection: props.onSelection, onRun: props.onRun };

  useLayoutEffect(() => {
    if (!host.current) return undefined;
    const extensions = [
      sourceActionKeys(() => handlers.current.onSave(), () => {
        if (!handlers.current.onRun) return false;
        handlers.current.onRun();
        return true;
      }),
      EDITOR_WORDS,
      editorTheme,
      syntaxHighlighting(codeColors),
      EditorView.updateListener.of((update) => {
        if (update.docChanged) handlers.current.onChange(update.state.sliceDoc());
        if (!props.fit && (update.docChanged || update.selectionSet || diagnosticCount(update.startState) !== diagnosticCount(update.state))) setPosition(positionOf(update.state));
        if (update.selectionSet) {
          const range = update.state.selection.main;
          handlers.current.onLine?.(update.state.doc.lineAt(range.head).number);
          handlers.current.onSelection?.(
            range.empty ? null : { text: update.state.sliceDoc(range.from, range.to), line: update.state.doc.lineAt(range.from).number },
          );
        }
      }),
      EditorView.contentAttributes.of({ "aria-label": props.label ?? t("Source file"), spellcheck: "false", autocapitalize: "off", autocorrect: "off" }),
      ...(props.readOnly ? [EditorState.readOnly.of(true)] : []),
    ];
    const cached = props.cacheKey ? props.documents?.open(props.cacheKey, props.initialContent, props.language, extensions) : undefined;
    const view = new EditorView({ state: cached?.state ?? createSourceState(props.initialContent, props.language, extensions), parent: host.current, scrollTo: cached?.scroll });
    editor.current = view;
    setLanguageStatus(null);
    const binding = props.languageServices && props.path ? props.languageServices.attach(view, props.path, props.language, props.draft ?? false, setLanguageStatus) : null;
    languageBinding.current = binding;
    setPosition(positionOf(view.state));
    const range = view.state.selection.main;
    handlers.current.onSelection?.(range.empty ? null : { text: view.state.sliceDoc(range.from, range.to), line: view.state.doc.lineAt(range.from).number });
    return () => {
      binding?.close();
      languageBinding.current = null;
      closeCompletion(view);
      // Layout cleanup runs before React removes this pane; a detached editor has already lost its scroll position.
      if (props.cacheKey) props.documents?.remember(props.cacheKey, { state: view.state, language: props.language, scroll: view.scrollSnapshot() });
      editor.current = null;
      view.destroy();
    };
    // Only a new document replaces the editor: its content then lives in the editor.
  }, [props.documentKey, props.language, props.documents, props.cacheKey, props.languageServices, props.path]);

  useLayoutEffect(() => {
    const view = editor.current;
    if (!view || !props.jump) return;
    const anchor = view.state.doc.line(Math.max(1,Math.min(props.jump.line,view.state.doc.lines))).from;
    view.dispatch({selection:{anchor},scrollIntoView:true});
    view.focus();
  },[props.jump]);

  return <div className={props.fit ? "min-w-0 overflow-hidden rounded-md border border-transparent bg-(--card-solid) [--editor-ground:var(--card-solid)] focus-within:border-ring [&_.cm-editor]:h-auto" : "@container flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden"}>
    <div ref={host} className={props.fit ? "min-w-0" : "min-h-0 flex-1 overflow-hidden [&_.cm-editor]:h-full"} />
    {!props.fit ? (
      // On the right by the margin of what comes first, so that a line too long for its pane is cut at its end and not at the place in the file.
      <div className="flex h-7 flex-none items-center overflow-hidden border-t border-border bg-stage px-2 text-2xs whitespace-nowrap text-muted-foreground tabular-nums" aria-label={t("Editor status")}>
        {position.problems ? (
          <button type="button" className={classes(STATUS_BUTTON, "mr-auto text-wait hover:text-wait")} onClick={() => { if (editor.current) openLintPanel(editor.current); }}>
            <span className="size-1.5 rounded-full bg-current" aria-hidden="true" />
            {t("{count} problems", { count: position.problems })}
          </button>
        ) : null}
        <button type="button" className={classes(STATUS_BUTTON, "flex-none", !position.problems && "ml-auto")} title={t("Go to line (Ctrl+G)")} onClick={() => { if (editor.current) { editor.current.focus(); gotoLine(editor.current); } }}>{t("Ln {line}, Col {column}", { line: position.line, column: position.column })}</button>
        {position.selected ? <span className={STATUS}>{t("{count} selected", { count: position.selected })}</span> : null}
        <span className={classes(STATUS, "@max-[640px]:hidden")}>{position.unit === "\t" ? t("Tabs: {count}", { count: position.tabSize }) : t("Spaces: {count}", { count: position.unit.length })}</span>
        <span className={classes(STATUS, "@max-[640px]:hidden")}>UTF-8 · {position.eol}</span>
        <span className={classes(STATUS, "@max-[520px]:hidden")}>{languageNames[props.language]}</span>
        {languageStatus ? <span className={classes(STATUS, languageStatus.state === "ready" && "text-good")} title={languageStatus.message ?? languageStatus.server}>{languageStatus.state === "ready" ? languageStatus.server : languageStatus.state === "starting" ? t("LSP starting…") : t("LSP unavailable")}</span> : null}
        {languageStatus && languageStatus.state !== "starting" ? <button type="button" className={classes(STATUS_BUTTON, "w-6 justify-center px-0")} aria-label={t("Restart language server")} title={t("Restart language server")} onClick={() => languageBinding.current?.restart()}><RefreshMark className="size-3.5" /></button> : null}
        {languageStatus?.state === "unavailable" && props.language === "python" && props.onConfigureLanguageServer ? <button type="button" className={STATUS_BUTTON} onClick={props.onConfigureLanguageServer}>{t("Set up LSP")}</button> : null}
        <button type="button" className={STATUS_BUTTON} onClick={() => setHelp(true)}>{t("Editor shortcuts")}</button>
      </div>
    ) : null}
    <Dialog open={help} onOpenChange={setHelp}>
      <DialogContent>
        <DialogHeader><DialogTitle>{t("Editor shortcuts")}</DialogTitle><DialogDescription>{t("Local language servers provide types, diagnostics and definitions when connected. Without a server, syntax and document completions still work.")}</DialogDescription></DialogHeader>
        <dl className="grid grid-cols-[auto_minmax(0,1fr)] items-baseline gap-x-6 gap-y-2 text-xs">
          {EDITOR_KEYS.map(([keys, does]) => (
            <Fragment key={keys}>
              <dt className="font-medium whitespace-nowrap">{keys}</dt>
              <dd className="m-0 text-muted-foreground">{does}</dd>
            </Fragment>
          ))}
        </dl>
        <DialogFooter><Button variant="outline" onClick={() => setHelp(false)}>{t("Close")}</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  </div>;
}
