import katex from "katex";
import "katex/dist/katex.min.css";
import { createContext, useContext, useState, type ReactNode } from "react";
import { t } from "../domain/i18n.js";
import { parseMarkdown, type Block, type Inline } from "../domain/markdown.js";
import { Button } from "./ui/base/Button.js";
import { classes } from "./ui/base/classes.js";

const CODE = "rounded-[4px] bg-foreground/7 box-decoration-clone px-1 py-px text-xs";
const HEADING = ["text-base font-semibold", "text-base font-semibold", "text-sm font-semibold", "text-sm font-semibold", "text-sm font-semibold", "text-sm font-semibold"];

/** Set around text whose formulas are to stand as MathML, which a page shows without KaTeX's own styles and fonts. */
export const MathAsMarkup = createContext(false);

/** A reply as the assistant wrote it: Markdown drawn as headings, lists, tables and quotes, with fenced code as copyable snippets. */
export function FormattedOutput(props: { text: string }) {
  const blocks = parseMarkdown(props.text);
  return <div className="flex min-w-0 flex-col gap-3">{blocks.map((block, index) => <Blocks key={index} block={block} />)}</div>;
}

/** One block, drawn. */
function Blocks(props: { block: Block }) {
  const { block } = props;
  switch (block.kind) {
    case "heading": {
      const Tag = `h${Math.min(block.level + 2, 6)}` as "h3" | "h4" | "h5" | "h6";
      return <Tag className={classes("m-0 mt-2 first:mt-0", HEADING[block.level - 1] ?? HEADING[5])}>{inlines(block.children)}</Tag>;
    }
    case "paragraph":
      return <p className="m-0 whitespace-pre-wrap">{inlines(block.children)}</p>;
    case "list": {
      const Tag = block.ordered ? "ol" : "ul";
      return (
        <Tag className={classes("m-0 flex flex-col gap-1 pl-5", block.ordered ? "list-decimal marker:text-muted-foreground" : "list-disc marker:text-(--subtle)")} start={block.ordered && block.start !== 1 ? block.start : undefined}>
          {block.items.map((item, index) => (
            <li key={index} className="whitespace-pre-wrap">
              {inlines(item.children)}
              {item.nested ? <div className="mt-1"><Blocks block={item.nested} /></div> : null}
            </li>
          ))}
        </Tag>
      );
    }
    case "quote":
      return (
        <blockquote className="m-0 flex flex-col gap-2 border-l-2 border-input pl-3 text-muted-foreground">
          {block.blocks.map((inner, index) => <Blocks key={index} block={inner} />)}
        </blockquote>
      );
    case "code":
      return <CodeSnippet lang={block.lang} code={block.text} />;
    case "math":
      return <Formula text={block.text} display />;
    case "table": {
      const cell = (column: number) => classes("border-b border-border py-1.5 pr-4 pl-0 text-left align-top last:pr-0", isFigures(block.rows, column) && "text-right tabular-nums");
      return (
        <div className="overflow-x-auto">
          {/* Its words break between words only: where they do not fit, the box scrolls. */}
          <table className="text-sm [overflow-wrap:normal]">
            <thead>
              <tr>{block.header.map((words, index) => <th key={index} className={classes(cell(index), "text-xs font-medium text-muted-foreground")}>{inlines(words)}</th>)}</tr>
            </thead>
            <tbody>
              {block.rows.map((row, rowIndex) => (
                <tr key={rowIndex}>{block.header.map((_, index) => <td key={index} className={cell(index)}>{inlines(row[index] ?? [])}</td>)}</tr>
              ))}
            </tbody>
          </table>
        </div>
      );
    }
    case "rule":
      return <hr className="my-1 w-full border-0 border-t border-border" />;
  }
}

/** The words of a cell, without their marks. */
function plain(items: Inline[]): string {
  return items.map((inline) => ("children" in inline ? plain(inline.children) : inline.text)).join("");
}

/** Whether a column holds figures and nothing else: those line up at their right edge. */
function isFigures(rows: Inline[][][], column: number): boolean {
  const cells = rows.map((row) => plain(row[column] ?? []).trim()).filter(Boolean);
  return cells.length > 0 && cells.every((cell) => /^[^\p{L}]*\d[^\p{L}]*$/u.test(cell));
}

/** The marks inside a block. A link opens in the browser: the shell sends a new window's address there. */
function inlines(items: Inline[]): ReactNode[] {
  return items.map((inline, index) => {
    switch (inline.kind) {
      case "text":
        return inline.text;
      case "code":
        return <code key={index} className={CODE}>{inline.text}</code>;
      case "math":
        return <Formula key={index} text={inline.text} />;
      case "strong":
        return <strong key={index} className="font-semibold">{inlines(inline.children)}</strong>;
      case "em":
        return <em key={index}>{inlines(inline.children)}</em>;
      case "strike":
        return <s key={index}>{inlines(inline.children)}</s>;
      case "link":
        return <a key={index} href={inline.href} target="_blank" rel="noreferrer" title={inline.href} className="text-primary underline decoration-primary/40 underline-offset-3 hover:decoration-primary">{inlines(inline.children)}</a>;
    }
  });
}

/**
 * A formula set by KaTeX. Its output is markup KaTeX builds itself from the formula, with nothing from the formula
 * trusted (`trust` stays off, so no links or images); a formula it cannot read is shown as written, in red.
 */
function Formula(props: { text: string; display?: boolean }) {
  const output = useContext(MathAsMarkup) ? "mathml" : "html";
  const html = katex.renderToString(props.text, { displayMode: props.display ?? false, throwOnError: false, output, strict: "ignore" });
  // eslint-disable-next-line react/no-danger
  return <span className={props.display ? "block overflow-x-auto py-1" : undefined} dangerouslySetInnerHTML={{ __html: html }} />;
}

/** Code to read or to take along, on a veil of its own, which shows on a page and in a pane alike. */
function CodeSnippet(props: { lang: string; code: string }) {
  const [copied, setCopied] = useState(false);
  function copy() {
    void navigator.clipboard?.writeText(props.code);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1500);
  }
  return (
    <div className="overflow-hidden rounded-lg bg-card">
      <div className="flex items-center justify-between pt-1 pr-1 pl-3 text-2xs text-muted-foreground">
        <span>{props.lang || t("code")}</span>
        <Button variant="ghost" size="small" className="h-6 px-2 text-2xs text-muted-foreground" onClick={copy}>
          {copied ? t("Copied") : t("Copy")}
        </Button>
      </div>
      <pre className="overflow-x-auto px-3 pt-0.5 pb-3 text-xs leading-normal">
        <code>{props.code}</code>
      </pre>
    </div>
  );
}
