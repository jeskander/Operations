// The simple version's note is stored as BlockNote's own blocks (content.noteDoc). This makes the
// note's HTML copy (content.note) from them, which search, the agent's reading and copying use. The
// copy is only ever written from the blocks, never read back into them.

type Styles = { bold?: true; italic?: true; underline?: true; strike?: true; code?: true; backgroundColor?: string; textColor?: string };
type Text = { type: "text"; text: string; styles: Styles };
type Link = { type: "link"; href: string; content: Text[] };
export type Inline = Text | Link;
export type NoteBlock = { id?: string; type: string; props?: Record<string, unknown>; content?: unknown; children?: NoteBlock[] };

/** The stored note: its blocks, and a signature of the HTML copy saved with them. */
export type NoteDoc = { blocks: NoteBlock[]; sig: string };

const COLOURS = new Set(["yellow", "green", "blue", "red"]);

/** A short signature of the HTML copy: if the copy changes without the blocks, they no longer match. */
export function noteSig(html: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < html.length; i++) {
    h ^= html.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return `${html.length.toString(36)}-${(h >>> 0).toString(36)}`;
}


const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

function runHtml(t: Text): string {
  let s = esc(t.text).replace(/\n/g, "<br>");
  const st = t.styles ?? {};
  if (st.code) s = `<code>${s}</code>`;
  if (st.strike) s = `<s>${s}</s>`;
  if (st.underline) s = `<u>${s}</u>`;
  if (st.italic) s = `<em>${s}</em>`;
  if (st.bold) s = `<strong>${s}</strong>`;
  if (st.backgroundColor && st.backgroundColor !== "default") s = `<mark data-color="${COLOURS.has(st.backgroundColor) ? st.backgroundColor : "yellow"}">${s}</mark>`;
  return s;
}

function inlineHtml(content: unknown): string {
  if (!Array.isArray(content)) return "";
  return (content as Inline[])
    .map((i) => (i.type === "link" ? `<a href="${esc(i.href)}">${(i.content ?? []).map(runHtml).join("")}</a>` : i.type === "text" ? runHtml(i) : ""))
    .join("");
}

const linesHtml = (content: unknown) => inlineHtml(content).split("<br>").map((l) => `<p>${l}</p>`).join("");

function cellContent(cell: unknown): unknown {
  return cell && typeof cell === "object" && !Array.isArray(cell) && "content" in cell ? (cell as { content: unknown }).content : cell;
}

/** The blocks inside a block that isn't a list or toggle follow it, marked with their depth. */
export function blocksToHtml(list: NoteBlock[], depth = 0): string {
  const at = (tag: string) => (depth ? `<${tag} data-indent="${depth}"` : `<${tag}`);
  const indented = (kids: NoteBlock[]) => (kids.length ? blocksToHtml(kids, depth + 1) : "");
  let html = "";
  let i = 0;
  while (i < list.length) {
    const b = list[i];
    const kids = b.children ?? [];
    if (b.type === "bulletListItem" || b.type === "numberedListItem" || b.type === "checkListItem") {
      const kind = b.type;
      let items = "";
      while (i < list.length && list[i].type === kind) {
        const it = list[i];
        const inner = blocksToHtml(it.children ?? []);
        items +=
          kind === "checkListItem"
            ? `<li data-type="taskItem" data-checked="${(it.props as { checked?: boolean })?.checked ? "true" : "false"}"><p>${inlineHtml(it.content)}</p>${inner}</li>`
            : `<li><p>${inlineHtml(it.content)}</p>${inner}</li>`;
        i++;
      }
      html += kind === "numberedListItem" ? `${at("ol")}>${items}</ol>` : kind === "checkListItem" ? `${at("ul")} data-type="taskList">${items}</ul>` : `${at("ul")}>${items}</ul>`;
      continue;
    }
    const line = inlineHtml(b.content);
    if (b.type === "heading") {
      const l = Math.min(3, Math.max(1, Number((b.props as { level?: number })?.level ?? 1)));
      html += `${at(`h${l}`)}>${line}</h${l}>` + indented(kids);
    } else if (b.type === "toggleListItem") html += `${at("details")}><summary>${line}</summary><div data-type="detailsContent">${blocksToHtml(kids) || "<p></p>"}</div></details>`;
    else if (b.type === "quote") html += `${at("blockquote")}>${linesHtml(b.content)}</blockquote>` + indented(kids);
    else if (b.type === "callout") html += `${at("div")} data-type="callout">${linesHtml(b.content)}</div>` + indented(kids);
    else if (b.type === "codeBlock") html += `${at("pre")}><code>${esc((b.content as Text[] | undefined)?.map((t) => t.text).join("") ?? "")}</code></pre>` + indented(kids);
    else if (b.type === "divider") html += `${at("hr")}>`;
    else if (b.type === "table") {
      const t = b.content as { headerRows?: number; rows: { cells: unknown[] }[] } | undefined;
      const rows = (t?.rows ?? [])
        .map((r, ri) => {
          const tag = ri < (t?.headerRows ?? 0) ? "th" : "td";
          return `<tr>${r.cells.map((c) => `<${tag}><p>${inlineHtml(cellContent(c))}</p></${tag}>`).join("")}</tr>`;
        })
        .join("");
      html += `${at("table")}><tbody>${rows}</tbody></table>`;
    } else html += `${at("p")}>${line}</p>` + indented(kids);
    i++;
  }
  return html;
}

