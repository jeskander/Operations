import { blocksToHtml, noteSig, type Inline, type NoteBlock, type NoteDoc } from "./note-blocks";

/**
 * Claude's edits to the simple version's note, made on the note's own blocks (BlockNote's), never by
 * rewriting it. Claude reads an outline with a short id on every block and answers with a few edits;
 * only the blocks it names are touched, so everything else keeps its formatting exactly.
 */

/* ---------- The outline Claude reads ---------- */

const TYPE_NAME: Record<string, string> = {
  paragraph: "text",
  heading: "heading",
  bulletListItem: "bullet",
  numberedListItem: "number",
  checkListItem: "todo",
  toggleListItem: "toggle",
  quote: "quote",
  callout: "callout",
  codeBlock: "code",
  divider: "divider",
  table: "table",
};
const BN_TYPE: Record<string, string> = Object.fromEntries(Object.entries(TYPE_NAME).map(([k, v]) => [v, k]));
const EDITABLE = new Set(["text", "heading", "bullet", "number", "todo", "toggle", "quote", "callout", "code", "divider"]);

/** A block's short id, as Claude sees it. */
const short = (b: NoteBlock) => (b.id ?? "").replace(/-/g, "").slice(0, 8);

/** Inline content as Markdown-style text: **bold**, *italic*, <u>underline</u>, `code`, [link](url), ==colour:highlight==. */
export function inlineText(content: unknown): string {
  if (!Array.isArray(content)) return "";
  return (content as Inline[])
    .map((i) => {
      if (i.type === "link") return `[${(i.content ?? []).map((t) => t.text).join("")}](${i.href})`;
      if (i.type !== "text") return "";
      let s = i.text;
      const st = i.styles ?? {};
      if (st.code) s = `\`${s}\``;
      if (st.underline) s = `<u>${s}</u>`;
      if (st.italic) s = `*${s}*`;
      if (st.bold) s = `**${s}**`;
      if (st.backgroundColor && st.backgroundColor !== "default") s = `==${st.backgroundColor}:${s}==`;
      return s;
    })
    .join("");
}

function tableText(content: unknown): string {
  const t = content as { rows?: { cells: unknown[] }[] } | undefined;
  return (t?.rows ?? []).map((r) => r.cells.map((c) => inlineText(c && typeof c === "object" && !Array.isArray(c) && "content" in c ? (c as { content: unknown }).content : c)).join(" | ")).join(" / ");
}

const lineOf = (b: NoteBlock) => (b.type === "table" ? tableText(b.content) : b.type === "codeBlock" ? ((b.content as { text?: string }[] | undefined) ?? []).map((t) => t.text ?? "").join("") : inlineText(b.content));

/** The note as Claude reads it: one block a line, indented as nested, with its short id. */
export function noteOutline(doc: NoteDoc): string {
  const out: string[] = [];
  const walk = (list: NoteBlock[], depth: number) => {
    for (const b of list) {
      const kind = TYPE_NAME[b.type] ?? b.type;
      const extra = b.type === "heading" ? ` h${(b.props?.level as number) ?? 1}` : b.type === "checkListItem" ? (b.props?.checked ? " done" : " open") : "";
      out.push(`${"  ".repeat(depth)}[${short(b)}] ${kind}${extra}: ${lineOf(b)}`);
      walk(b.children ?? [], depth + 1);
    }
  };
  walk(doc.blocks, 0);
  return out.join("\n") || "(empty)";
}

/** The note as plain readable lines, for the change card. */
export function noteReadable(doc: NoteDoc): string {
  const out: string[] = [];
  const walk = (list: NoteBlock[], depth: number) => {
    for (const b of list) {
      const mark =
        b.type === "toggleListItem" ? "▸ " : b.type === "bulletListItem" ? "• " : b.type === "numberedListItem" ? "1. " : b.type === "checkListItem" ? (b.props?.checked ? "[x] " : "[ ] ") : b.type === "heading" ? "# " : "";
      const text = lineOf(b).replace(/==\w+:(.*?)==/g, "$1").replace(/\*\*|<\/?u>|`/g, "").replace(/\*(.*?)\*/g, "$1");
      if (text || b.type !== "paragraph") out.push(`${"   ".repeat(depth)}${mark}${text}`);
      walk(b.children ?? [], depth + 1);
    }
  };
  walk(doc.blocks, 0);
  return out.join("\n");
}

/* ---------- Claude's text back into blocks ---------- */

const COLOURS = new Set(["yellow", "green", "blue", "red"]);

/** Markdown-style text (as in the outline) into inline content. */
export function parseInline(src: string): Inline[] {
  const out: Inline[] = [];
  type St = { bold?: true; italic?: true; underline?: true; code?: true; backgroundColor?: string };
  const push = (text: string, styles: St) => {
    if (!text) return;
    const last = out[out.length - 1];
    if (last?.type === "text" && JSON.stringify(last.styles) === JSON.stringify(styles)) last.text += text;
    else out.push({ type: "text", text, styles: { ...styles } });
  };
  const RULES: [RegExp, (m: RegExpExecArray, st: St) => void][] = [
    [/^==(?:(\w+):)?([\s\S]+?)==/, (m, st) => walk(m[2], { ...st, backgroundColor: m[1] && COLOURS.has(m[1]) ? m[1] : "yellow" })],
    [/^\*\*([\s\S]+?)\*\*/, (m, st) => walk(m[1], { ...st, bold: true })],
    [/^<u>([\s\S]+?)<\/u>/, (m, st) => walk(m[1], { ...st, underline: true })],
    [/^\*([^*\s][^*]*?)\*/, (m, st) => walk(m[1], { ...st, italic: true })],
    [/^`([^`]+)`/, (m, st) => push(m[1], { ...st, code: true })],
    [
      /^\[([^\]]+)\]\(([^)\s]+)\)/,
      (m, st) => out.push({ type: "link", href: /^(javascript|data|vbscript):/i.test(m[2]) ? "#" : m[2], content: [{ type: "text", text: m[1], styles: { ...st } }] }),
    ],
  ];
  function walk(s: string, st: St) {
    let plain = "";
    let i = 0;
    while (i < s.length) {
      const rest = s.slice(i);
      let hit = false;
      for (const [re, fn] of RULES) {
        const m = re.exec(rest);
        if (m) {
          push(plain, st);
          plain = "";
          fn(m, st);
          i += m[0].length;
          hit = true;
          break;
        }
      }
      if (!hit) plain += s[i++];
    }
    push(plain, st);
  }
  walk(src, {});
  return out;
}

export type NewNoteBlock = { id?: string; type?: string; text?: string; level?: number | null; checked?: boolean | null; children?: NewNoteBlock[] };

type Place = { after?: string | null; before?: string | null; inside?: string | null; at?: "start" | "end" | null };
export type NoteEdit = Place & { action: string; id?: string; blocks?: NewNoteBlock[]; text?: string; type?: string; level?: number | null; checked?: boolean | null };

const uuid = () => (globalThis.crypto?.randomUUID ? globalThis.crypto.randomUUID() : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`);

/** Claude's new block, or the block it names unchanged when it sends it back as it was (its formatting kept). */
function makeBlock(n: NewNoteBlock, old: Map<string, NoteBlock>): NoteBlock {
  const kind = EDITABLE.has(n.type ?? "") ? (n.type as string) : "text";
  const was = n.id ? old.get(n.id) : undefined;
  const children = (n.children ?? []).map((c) => makeBlock(c, old));
  const sameText = !!was && (n.text === undefined || n.text === lineOf(was));
  if (was && sameText && TYPE_NAME[was.type] === kind) return { ...was, children };
  // Same words as before: keep the block's own text (with any formatting the outline can't show).
  const keepContent = was && sameText && was.type !== "table" && was.type !== "codeBlock" && kind !== "code" && kind !== "divider";
  return {
    id: uuid(),
    type: BN_TYPE[kind],
    props: {
      ...(keepContent ? Object.fromEntries(Object.entries(was!.props ?? {}).filter(([k]) => k === "textColor" || k === "backgroundColor" || k === "textAlignment")) : {}),
      ...(kind === "heading" ? { level: Math.max(1, Math.min(3, Number(n.level) || 2)) } : kind === "todo" ? { checked: n.checked === true } : {}),
    },
    content: kind === "divider" ? undefined : keepContent ? was!.content : kind === "code" ? [{ type: "text", text: n.text ?? "", styles: {} }] : parseInline(n.text ?? ""),
    children,
  };
}

/* ---------- Applying the edits ---------- */

type Spot = { list: NoteBlock[]; index: number; block: NoteBlock };

function findSpot(list: NoteBlock[], id: string): Spot | null {
  for (let index = 0; index < list.length; index++) {
    const block = list[index];
    if (short(block) === id || block.id === id) return { list, index, block };
    const inner = findSpot(block.children ?? (block.children = []), id);
    if (inner) return inner;
  }
  return null;
}

function allBlocks(list: NoteBlock[], into = new Map<string, NoteBlock>()) {
  for (const b of list) {
    into.set(short(b), b);
    allBlocks(b.children ?? [], into);
  }
  return into;
}

/** Where a place points: the list to insert into and the index there. */
function locate(root: NoteBlock[], p: Place): { list: NoteBlock[]; index: number } | null {
  if (p.inside) {
    const s = findSpot(root, p.inside);
    if (!s) return null;
    const kids = s.block.children ?? (s.block.children = []);
    return { list: kids, index: p.at === "start" ? 0 : kids.length };
  }
  if (p.after) {
    const s = findSpot(root, p.after);
    return s && { list: s.list, index: s.index + 1 };
  }
  if (p.before) {
    const s = findSpot(root, p.before);
    return s && { list: s.list, index: s.index };
  }
  return { list: root, index: p.at === "start" ? 0 : root.length };
}

const contains = (b: NoteBlock, id: string): boolean => (b.children ?? []).some((c) => short(c) === id || contains(c, id));

/** Apply Claude's edits to the note. Edits that point at something missing are skipped and reported. */
export function applyNoteEdits(doc: NoteDoc, edits: NoteEdit[]): { doc: NoteDoc; html: string; problems: string[] } {
  const root: NoteBlock[] = structuredClone(doc.blocks);
  const old = allBlocks(structuredClone(doc.blocks));
  const problems: string[] = [];

  for (const e of edits ?? []) {
    const id = typeof e?.id === "string" ? e.id.replace(/^\[|\]$/g, "") : "";
    switch (e?.action) {
      case "insert": {
        const where = locate(root, e);
        if (!where) {
          problems.push(`couldn't find where to add "${e.blocks?.[0]?.text ?? ""}"`);
          break;
        }
        where.list.splice(where.index, 0, ...(e.blocks ?? []).map((n) => makeBlock({ ...n, id: undefined }, old)));
        break;
      }
      case "update": {
        const s = findSpot(root, id);
        if (!s) {
          problems.push(`couldn't find a block to update (${id})`);
          break;
        }
        if (s.block.type === "table") {
          problems.push("tables can only be moved or removed");
          break;
        }
        const kind = e.type && EDITABLE.has(e.type) ? e.type : TYPE_NAME[s.block.type];
        const text = typeof e.text === "string" ? e.text : lineOf(s.block);
        const next = makeBlock({ id, type: kind, text, level: e.level ?? (s.block.props?.level as number | undefined), checked: e.checked ?? (s.block.props?.checked as boolean | undefined) }, old);
        next.children = s.block.children;
        if (next.id !== s.block.id) next.id = s.block.id; // the same block, changed
        if (kind === "heading" && e.level) next.props = { ...(next.props ?? {}), level: Math.max(1, Math.min(3, e.level)) };
        if (kind === "todo" && typeof e.checked === "boolean") next.props = { ...(next.props ?? {}), checked: e.checked };
        s.list[s.index] = next;
        break;
      }
      case "delete": {
        const s = findSpot(root, id);
        if (!s) problems.push(`couldn't find a block to remove (${id})`);
        else s.list.splice(s.index, 1);
        break;
      }
      case "move": {
        const s = findSpot(root, id);
        if (!s) {
          problems.push(`couldn't find a block to move (${id})`);
          break;
        }
        if ([e.after, e.before, e.inside].some((t) => t && (t === id || contains(s.block, t)))) {
          problems.push("can't move a block inside itself");
          break;
        }
        s.list.splice(s.index, 1);
        const where = locate(root, e);
        if (!where) {
          s.list.splice(s.index, 0, s.block);
          problems.push(`couldn't find where to move "${lineOf(s.block)}"`);
          break;
        }
        where.list.splice(where.index, 0, s.block);
        break;
      }
      case "replace_section": {
        const s = findSpot(root, id);
        if (!s) {
          problems.push(`couldn't find the section to rewrite (${id})`);
          break;
        }
        s.list.splice(s.index, 1, ...(e.blocks ?? []).map((n) => makeBlock(n, old)));
        break;
      }
      default:
        problems.push(`unknown edit "${e?.action}"`);
    }
  }

  const html = blocksToHtml(root);
  return { doc: { blocks: root, sig: noteSig(html) }, html, problems };
}

/* ---------- The tool ---------- */

const NEW_BLOCK = {
  type: "object",
  properties: {
    id: { type: "string", description: "Only when sending back an existing block unchanged (e.g. inside replace_section): its id. It is then kept exactly, formatting included." },
    type: { type: "string", enum: ["text", "heading", "bullet", "number", "todo", "toggle", "quote", "callout", "code", "divider"] },
    text: { type: "string", description: "The line, with **bold**, *italic*, <u>underline</u>, `code`, [link](url) and ==colour:highlight== (yellow, green, blue or red) as in the outline." },
    level: { type: ["integer", "null"], description: "Headings: 1, 2 or 3." },
    checked: { type: ["boolean", "null"], description: "To-dos." },
    children: { type: "array", items: { type: "object" }, description: "Blocks nested inside this one (same shape)." },
  },
  required: ["type"],
};

export const NOTE_EDIT_TOOL = {
  name: "edit_note",
  description:
    "Change the surgeon's note (the 'note' outline) with targeted edits: only the blocks you name change, everything else stays exactly as it is, formatting included. Prefer update and insert over replace_section. Shown to the surgeon as a change card to apply. One call per page.",
  input_schema: {
    type: "object",
    properties: {
      record_id: { type: "string", description: "The page's id." },
      summary: {
        type: "array",
        items: { type: "string" },
        description: "What you did, one short line each, saying where: 'Approach: added \"keep incision low\"'. Last, anything you weren't sure about, starting 'Check:'.",
      },
      edits: {
        type: "array",
        description: "Applied in order. Ids are the [ids] in the note outline.",
        items: {
          type: "object",
          properties: {
            action: {
              type: "string",
              enum: ["insert", "update", "delete", "move", "replace_section"],
              description:
                "insert: new blocks at a place. update: change one block's text, type, level or tick (leave out what you're not changing). delete: remove a block and everything nested in it. move: move a block (with what's nested in it) to a place. replace_section: rewrite one block and everything nested in it; send unchanged blocks back with their id to keep them exactly.",
            },
            id: { type: "string", description: "The block this edit is about." },
            after: { type: "string", description: "Place: straight after this block, at the same level." },
            before: { type: "string", description: "Place: just before this block, at the same level." },
            inside: { type: "string", description: "Place: nested inside this block (e.g. a toggle), at its end unless at is 'start'." },
            at: { type: "string", enum: ["start", "end"] },
            blocks: { type: "array", items: NEW_BLOCK, description: "For insert and replace_section." },
            text: { type: "string" },
            type: { type: "string" },
            level: { type: ["integer", "null"] },
            checked: { type: ["boolean", "null"] },
          },
          required: ["action"],
        },
      },
    },
    required: ["record_id", "summary", "edits"],
  },
};
