import "server-only";
import type { AgentAdapter, AgentRecord } from "@/shared/agent-server";
import { EDIT_TOOL, SYSTEM } from "./claude";
import { newId, normalize, searchText } from "./content";
import { getOperation, getSettings, listOperations, saveOperation } from "./data";
import { applyEdits, pageOutline, type Edit } from "./edits";
import { NOTE_EDIT_TOOL, applyNoteEdits, noteOutline, noteReadable, type NoteEdit } from "./note-edits";
import type { Block, Operation, OperationFields } from "./types";

/**
 * Operations' side of the shared agent: the operation pages. A page is structured (steps with tags,
 * kits, videos, questions), so changes go through Operations' own targeted edits (edit_page), which
 * leave every untouched line exactly as it was, and come back as a normal change card.
 */

const record = (op: Operation): AgentRecord => ({ id: op.id, label: op.name, detail: [op.region, op.subtitle].filter(Boolean).join(" · ") || undefined });

/** What's stored and compared: the page as saveOperation would keep it. */
const stored = (f: OperationFields) =>
  JSON.stringify({ name: f.name.trim(), region: f.region.trim() || "Other", subtitle: f.subtitle.trim(), content: normalize(f.content) });

/** The page as the change card shows it: readable lines, tags by name. */
function readable(f: OperationFields): string {
  const c = normalize(f.content);
  const name = (list: { id: string; name: string }[], id: string | null) => (id ? (list.find((x) => x.id === id)?.name ?? id) : null);
  const tags = (b: Block) => [name(c.kits, b.kit), name(c.techniques, b.technique), name(c.consultants, b.consultant)].filter(Boolean);
  const steps = c.blocks
    .filter((b) => b.type !== "divider")
    .map((b) => {
      const t = tags(b);
      const mark = b.depth === 0 && b.type === "toggle" ? "" : b.type === "number" ? "1. " : b.type === "todo" ? (b.checked ? "[x] " : "[ ] ") : "• ";
      const line = `${"   ".repeat(b.depth)}${mark}${b.depth === 0 && b.type === "toggle" ? b.text.toUpperCase() : b.text}${t.length ? ` [${t.join(", ")}]` : ""}`;
      return b.depth === 0 && b.type === "toggle" ? `\n${line}` : line;
    })
    .join("\n");
  return [
    `${f.name}${f.subtitle ? ` · ${f.subtitle}` : ""}`,
    steps.trim(),
    c.kits.length ? `Kits: ${c.kits.map((k) => k.name).join(", ")}` : "",
    c.videos.length ? `Videos: ${c.videos.map((v) => v.title).join("; ")}` : "",
    c.links.length ? `Links: ${c.links.map((v) => v.title).join("; ")}` : "",
    c.questions.length ? `Questions:\n${c.questions.map((q) => `Q: ${q.q}\nA: ${q.a}`).join("\n")}` : "",
    c.noteDoc ? `Note:\n${noteReadable(c.noteDoc)}` : "",
  ]
    .filter(Boolean)
    .join("\n\n");
}

const fieldsOf = (op: Operation): OperationFields => ({ name: op.name, region: op.region, subtitle: op.subtitle, content: op.content });

const editDef = EDIT_TOOL as { name: string; description: string; input_schema: { properties: Record<string, unknown>; required: string[] } };

export const operationsAgent: AgentAdapter = {
  app: "operations",
  appName: "Operations",
  recordWord: "page",
  instructions: async () => {
    const own = (await getSettings()).instructions?.trim();
    return `${own ? `The surgeon's standing instructions for this app:\n${own}\n\n` : ""}Operations holds the surgeon's personal notes on each operation they do, one page per operation.

To change a page, use edit_page: never propose_change. Make targeted edits; everything you don't touch stays exactly as it was.

A page with a "note" section (the surgeon's own note, from the simple version) is the one the surgeon reads and writes: put changes to it with edit_note, not edit_page, unless they ask about the full page's steps, kits or lists.

${SYSTEM}`;
  },

  async search(query) {
    const ops = await listOperations();
    const q = query.toLowerCase().split(/\s+/).filter(Boolean);
    const hits = q.length ? ops.filter((op) => q.every((w) => `${op.name} ${op.region} ${op.subtitle} ${searchText(op)}`.toLowerCase().includes(w))) : ops;
    // Name matches first.
    hits.sort((a, b) => Number(q.some((w) => b.name.toLowerCase().includes(w))) - Number(q.some((w) => a.name.toLowerCase().includes(w))));
    return hits.slice(0, 12).map(record);
  },

  async read(id) {
    const op = await getOperation(id);
    if (!op) return null;
    const note = op.content.noteDoc
      ? `\n\nnote (the surgeon's own note: change it with edit_note):\n${noteOutline(op.content.noteDoc)}`
      : op.content.note
        ? "\n\nnote: (written before notes were kept as blocks; it can be changed once the surgeon has opened it)"
        : "";
    return { record: record(op), text: pageOutline(op) + note, fields: [{ key: "page", label: "Page", value: stored(fieldsOf(op)), hidden: true }] };
  },

  async write(id, field, value) {
    if (field !== "page") throw new Error("Unknown field");
    const f = JSON.parse(value) as OperationFields;
    await saveOperation(id, f, "claude", "Applied from the agent");
  },

  tools: [
    {
      def: NOTE_EDIT_TOOL as never,
      async run(input) {
        const op = await getOperation(String(input.record_id));
        if (!op) return { result: "No such page." };
        if (!op.content.noteDoc) return { result: "This page's note hasn't been opened since notes became blocks, so it can't be changed yet. Ask the surgeon to open it once." };
        const { doc, html, problems } = applyNoteEdits(op.content.noteDoc, Array.isArray(input.edits) ? (input.edits as NoteEdit[]) : []);
        const after: OperationFields = { ...fieldsOf(op), content: { ...op.content, note: html, noteDoc: doc } };
        const summary = (Array.isArray(input.summary) ? input.summary.filter((x): x is string => typeof x === "string") : []).join("; ");
        return {
          result: `Shown as a change card${problems.length ? `, but some edits were skipped: ${problems.slice(0, 3).join("; ")}` : ""}. Nothing has changed until the surgeon applies it. Say any 'Check:' points in your reply.`,
          change: { recordId: op.id, field: "page", after: stored(after), summary, beforeText: readable(fieldsOf(op)), afterText: readable(after) },
        };
      },
    },
    {
      def: {
        name: "edit_page",
        description: `${editDef.description.replace("Call exactly once, last.", "")} Shown to the surgeon as a change card to apply. One call per page.`,
        input_schema: {
          type: "object",
          properties: {
            record_id: { type: "string", description: "The page's id." },
            debrief: { type: "string", description: "When the message is a dictated debrief of 25 words or more: the surgeon's words exactly, to keep on the page." },
            ...editDef.input_schema.properties,
          },
          required: ["record_id", ...editDef.input_schema.required],
        },
      },
      async run(input) {
        const op = await getOperation(String(input.record_id));
        if (!op) return { result: "No such page." };
        const edits = Array.isArray(input.edits) ? (input.edits as Edit[]) : [];
        const { fields, problems } = applyEdits(op, edits);
        const debrief = typeof input.debrief === "string" && input.debrief.trim() ? input.debrief.trim() : null;
        const after: OperationFields = debrief
          ? { ...fields, content: { ...fields.content, debriefs: [{ id: newId(), at: new Date().toISOString(), text: debrief }, ...fields.content.debriefs] } }
          : fields;
        const summary = (Array.isArray(input.summary) ? input.summary.filter((x): x is string => typeof x === "string") : []).join("; ");
        return {
          result: `Shown as a change card${problems.length ? `, but some edits were skipped: ${problems.slice(0, 3).join("; ")}` : ""}. Nothing has changed until the surgeon applies it. Say any 'Check:' points in your reply.`,
          change: { recordId: op.id, field: "page", after: stored(after), summary, beforeText: readable(fieldsOf(op)), afterText: readable(after) },
        };
      },
    },
  ],
};

