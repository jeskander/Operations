/*
 * Copy for pasting into Epic and other rich-text fields: Clinic's technique, shared (canonical copy in Theatres).
 * The Markdown becomes a fresh, plain HTML copy (never what's on screen with the app's styles):
 * <b>/<i> with explicit weight, Arial 11pt black, tables with simple borders. Then copied:
 *   1. through a hidden selection, the same path as selecting and pressing Ctrl+C (best for Epic),
 *   2. else through the Clipboard API, as HTML with plain text alongside,
 *   3. else as plain text.
 */
import { marked } from "marked";

/** Models sometimes put "- a - b - c" on one line: split it into a list. */
function normaliseLists(markdown: string): string {
  return markdown
    .split("\n")
    .map((line) => {
      const t = line.trimStart();
      if (t.startsWith("#") || t.startsWith("|") || t.startsWith("- ") || t.startsWith("* ") || /^\d+\./.test(t)) return line;
      if ((line.match(/ • /g) ?? []).length >= 2) return line.replace(/ • /g, "\n- ");
      if ((line.match(/ - /g) ?? []).length >= 2) return line.replace(/ - /g, "\n- ");
      return line;
    })
    .join("\n");
}

const CELL = "border:1px solid #999;padding:3px 6px;vertical-align:top;text-align:left;";

/** Markdown as the plain HTML older rich-text editors understand. */
export function markdownToHtml(markdown: string): string {
  const md = normaliseLists((markdown ?? "").trim());
  if (!md) return "";
  const html = marked.parse(md, { async: false, gfm: true, breaks: true }) as string;
  return html
    .replace(/<strong>/g, '<b style="font-weight:bold">')
    .replace(/<\/strong>/g, "</b>")
    .replace(/<em>/g, '<i style="font-style:italic">')
    .replace(/<\/em>/g, "</i>")
    .replace(/<table>/g, '<table style="border-collapse:collapse">')
    .replace(/<th( align="\w+")?>/g, `<th style="${CELL}font-weight:bold">`)
    .replace(/<td( align="\w+")?>/g, `<td style="${CELL}">`);
}

export function htmlToPlain(html: string): string {
  const el = document.createElement("div");
  el.innerHTML = html;
  // Cells side by side with " | ", as on a theatre list.
  el.querySelectorAll("tr").forEach((tr) => {
    tr.textContent = [...tr.children].map((c) => c.textContent?.trim()).join(" | ");
  });
  el.querySelectorAll("li").forEach((li) => li.prepend("- "));
  document.body.appendChild(el);
  el.style.cssText = "position:fixed;left:-9999px;top:0;";
  const text = el.innerText;
  el.remove();
  return text.replace(/\n{3,}/g, "\n\n").trim();
}

/** The Ctrl+C path: select a hidden copy and copy it. */
function copyViaSelection(html: string): boolean {
  const el = document.createElement("div");
  el.contentEditable = "true";
  el.style.cssText =
    "position:fixed;left:-9999px;top:0;white-space:normal;color:#000;background:#fff;font-weight:normal;font-family:Arial,sans-serif;font-size:11pt;";
  el.innerHTML = html;
  document.body.appendChild(el);
  const range = document.createRange();
  range.selectNodeContents(el);
  const sel = window.getSelection();
  const kept = sel && sel.rangeCount ? sel.getRangeAt(0) : null;
  sel?.removeAllRanges();
  sel?.addRange(range);
  let ok = false;
  try {
    ok = document.execCommand("copy");
  } catch {
    ok = false;
  }
  sel?.removeAllRanges();
  if (kept) sel?.addRange(kept);
  el.remove();
  return ok;
}

/** Copy Markdown as formatted text, ready to paste into Epic. */
export async function copyMarkdown(markdown: string): Promise<void> {
  const html = markdownToHtml(markdown);
  const plain = html ? htmlToPlain(html) : "";
  if (html && copyViaSelection(html)) return;
  if (html && typeof ClipboardItem !== "undefined" && navigator.clipboard?.write) {
    try {
      await navigator.clipboard.write([
        new ClipboardItem({
          "text/html": new Blob([`<html><body><!--StartFragment-->${html}<!--EndFragment--></body></html>`], { type: "text/html" }),
          "text/plain": new Blob([plain], { type: "text/plain" }),
        }),
      ]);
      return;
    } catch {
      /* plain text next */
    }
  }
  await navigator.clipboard.writeText(plain);
}

/** Copy plain text as it is, for plain fields (request lines, emails). */
export async function copyPlain(text: string): Promise<void> {
  const el = document.createElement("textarea");
  el.value = text;
  el.setAttribute("readonly", "");
  el.style.cssText = "position:fixed;left:-9999px;top:0;";
  document.body.appendChild(el);
  el.select();
  let ok = false;
  try {
    ok = document.execCommand("copy");
  } catch {
    ok = false;
  }
  el.remove();
  if (!ok) await navigator.clipboard.writeText(text);
}
