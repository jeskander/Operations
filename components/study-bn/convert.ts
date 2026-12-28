// The note is stored as HTML (content.note), which Claude, the agent and the full page also read and
// write. These turn that HTML into BlockNote's blocks and back, so the editor can be BlockNote while
// the stored note keeps its form: <mark data-color>, <details>, task lists, tables, callouts.

type Styles = { bold?: true; italic?: true; underline?: true; strike?: true; code?: true; backgroundColor?: string };
type Text = { type: "text"; text: string; styles: Styles };
type Link = { type: "link"; href: string; content: Text[] };
type Inline = Text | Link;
export type NoteBlock = { type: string; props?: Record<string, unknown>; content?: unknown; children?: NoteBlock[] };

const COLOURS = new Set(["yellow", "green", "blue", "red"]);

/* ---------- HTML → blocks ---------- */

function inline(node: Node, styles: Styles = {}, out: Inline[] = []): Inline[] {
  for (const n of Array.from(node.childNodes)) {
    if (n.nodeType === 3) {
      const text = (n.textContent ?? "").replace(/\s+/g, " ");
      if (text) out.push({ type: "text", text, styles: { ...styles } });
      continue;
    }
    if (n.nodeType !== 1) continue;
    const el = n as HTMLElement;
    const tag = el.tagName;
    if (tag === "BR") {
      out.push({ type: "text", text: "\n", styles: { ...styles } });
      continue;
    }
    if (tag === "A") {
      const kids = inline(el, styles).flatMap((k) => (k.type === "link" ? k.content : [k]));
      out.push({ type: "link", href: el.getAttribute("href") ?? "", content: kids });
      continue;
    }
    const s: Styles = { ...styles };
    if (tag === "STRONG" || tag === "B") s.bold = true;
    if (tag === "EM" || tag === "I") s.italic = true;
    if (tag === "U") s.underline = true;
    if (tag === "S" || tag === "DEL" || tag === "STRIKE") s.strike = true;
    if (tag === "CODE") s.code = true;
    const colour = tag === "MARK" ? (el.dataset.color ?? "yellow") : el.dataset.styleType === "backgroundColor" ? el.dataset.value : undefined;
    if (colour) s.backgroundColor = COLOURS.has(colour) ? colour : "yellow";
    inline(el, s, out);
  }
  return out;
}

/** Trim the start and end of a line, and join neighbouring runs that look the same. */
function tidy(items: Inline[]): Inline[] {
  const out: Inline[] = [];
  for (const it of items) {
    const last = out[out.length - 1];
    if (it.type === "text" && last?.type === "text" && JSON.stringify(last.styles) === JSON.stringify(it.styles)) last.text += it.text;
    else out.push(it);
  }
  const first = out[0];
  if (first?.type === "text") first.text = first.text.replace(/^ +/, "");
  const end = out[out.length - 1];
  if (end?.type === "text") end.text = end.text.replace(/ +$/, "");
  return out.filter((i) => i.type !== "text" || i.text);
}

const lineOf = (el: Element) => tidy(inline(el));

/** Several paragraphs inside one inline block (a quote, a callout): one text with line breaks. */
function joinedLines(el: Element): Inline[] {
  const paras = Array.from(el.children).filter((c) => /^(P|H[1-6])$/.test(c.tagName));
  if (!paras.length) return lineOf(el);
  const out: Inline[] = [];
  paras.forEach((p, i) => {
    if (i) out.push({ type: "text", text: "\n", styles: {} });
    out.push(...lineOf(p));
  });
  return tidy(out);
}

function listItems(list: Element, type: string): NoteBlock[] {
  const out: NoteBlock[] = [];
  for (const li of Array.from(list.children)) {
    if (li.tagName !== "LI") continue;
    const task = list.getAttribute("data-type") === "taskList" || li.getAttribute("data-type") === "taskItem";
    const box = li.querySelector(":scope > input[type=checkbox], :scope > label > input[type=checkbox]") as HTMLInputElement | null;
    const kids = Array.from(li.children).filter((c) => c.tagName !== "LABEL" && c.tagName !== "INPUT");
    const firstP = kids.find((c) => c.tagName === "P" || c.tagName === "DIV");
    let content: Inline[];
    let rest: Element[];
    if (firstP && firstP.tagName === "P") {
      content = lineOf(firstP);
      rest = kids.filter((c) => c !== firstP);
    } else if (firstP && firstP.tagName === "DIV" && task) {
      // TipTap task items wrap their text in a <div>.
      const p = firstP.querySelector(":scope > p");
      content = p ? lineOf(p) : lineOf(firstP);
      rest = p ? Array.from(firstP.children).filter((c) => c !== p) : [];
    } else {
      // Text straight inside the <li>, with any nested lists after it.
      const clone = li.cloneNode(true) as Element;
      clone.querySelectorAll(":scope > ul, :scope > ol, :scope > input, :scope > label").forEach((x) => x.remove());
      content = lineOf(clone);
      rest = kids.filter((c) => c.tagName === "UL" || c.tagName === "OL");
    }
    const checked = li.getAttribute("data-checked") === "true" || !!box?.checked;
    out.push({
      type: task ? "checkListItem" : type,
      props: task ? { checked } : {},
      content,
      children: blocks(rest),
    });
  }
  return out;
}

function table(el: Element): NoteBlock {
  const rows = Array.from(el.querySelectorAll("tr"));
  const headerRows = rows.length && Array.from(rows[0].children).every((c) => c.tagName === "TH") ? 1 : 0;
  return {
    type: "table",
    props: {},
    content: {
      type: "tableContent",
      headerRows: headerRows || undefined,
      rows: rows.map((r) => ({ cells: Array.from(r.children).map((c) => joinedLines(c)) })),
    },
    children: [],
  };
}

/** A list of top-level elements as blocks. An element marked data-indent goes under the block above. */
function blocks(els: Element[]): NoteBlock[] {
  const out: NoteBlock[] = [];
  const push = (b: NoteBlock[], depth: number) => {
    let host: NoteBlock | undefined = out[out.length - 1];
    for (let d = 1; d < depth && host?.children?.length; d++) host = host.children[host.children.length - 1];
    if (depth > 0 && host) host.children = [...(host.children ?? []), ...b];
    else out.push(...b);
  };
  for (const el of els) {
    const tag = el.tagName;
    const indent = Math.max(0, Math.min(6, Number(el.getAttribute("data-indent") ?? 0) || 0));
    let b: NoteBlock[] = [];
    if (tag === "P") b = [{ type: "paragraph", content: lineOf(el) }];
    else if (/^H[1-6]$/.test(tag)) b = [{ type: "heading", props: { level: Math.min(3, Number(tag[1])) }, content: lineOf(el) }];
    else if (tag === "UL") b = listItems(el, "bulletListItem");
    else if (tag === "OL") b = listItems(el, "numberedListItem");
    else if (tag === "DETAILS") {
      const summary = el.querySelector(":scope > summary");
      const body = el.querySelector(':scope > div[data-type="detailsContent"]');
      const inner = body ? Array.from(body.children) : Array.from(el.children).filter((c) => c.tagName !== "SUMMARY");
      b = [{ type: "toggleListItem", content: summary ? lineOf(summary) : [], children: blocks(inner).filter((x) => !(x.type === "paragraph" && !(x.content as Inline[])?.length && inner.length === 1)) }];
    } else if (tag === "BLOCKQUOTE") b = [{ type: "quote", content: joinedLines(el) }];
    else if (tag === "PRE") b = [{ type: "codeBlock", content: [{ type: "text", text: el.textContent ?? "", styles: {} }] }];
    else if (tag === "HR") b = [{ type: "divider" }];
    else if (tag === "TABLE") b = [table(el)];
    else if (tag === "DIV" && el.getAttribute("data-type") === "callout") b = [{ type: "callout", content: joinedLines(el) }];
    else if (tag === "DIV" || tag === "SECTION") b = blocks(Array.from(el.children));
    else if (el.textContent?.trim()) b = [{ type: "paragraph", content: lineOf(el) }];
    if (b.length) push(b, indent);
  }
  return out;
}

export function htmlToBlocks(html: string): NoteBlock[] {
  const doc = new DOMParser().parseFromString(`<body>${html || ""}</body>`, "text/html");
  const out = blocks(Array.from(doc.body.children));
  return out.length ? out : [{ type: "paragraph", content: [] }];
}

/* ---------- blocks → HTML ---------- */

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

/** The note's text, for comparing two versions without the markup. */
export const textOf = (html: string) => {
  const div = document.createElement("div");
  div.innerHTML = html.replace(/<\/(p|li|h[1-6]|summary)>/g, "$&\n");
  return (div.textContent ?? "").replace(/\n{2,}/g, "\n").trim();
};
