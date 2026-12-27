import Anthropic from "@anthropic-ai/sdk";
import type {
  BetaContentBlockParam,
  BetaMessageParam,
  BetaToolUnion,
  BetaToolUseBlock,
} from "@anthropic-ai/sdk/resources/beta/messages/messages";
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import type { AgentApply, AgentChip, AgentEvent, AgentItem, AgentRequest, AgentSource } from "./agent-types";

/*
 * Server side of the shared agent (canonical copy in Theatres). Each app's app/api/agent/route.ts is
 * one line over agentRoute(), with the app's adapter: how to find, read and change its own records.
 *
 * The agent answers, looks things up, drafts, and proposes changes. It never changes anything itself:
 * every change is a card the surgeon applies, and every applied change can be undone.
 * One running conversation per app, in agent_items, until the surgeon clears it.
 */

const MODEL = "claude-opus-5-6";
const TABLE = "agent_items";
/** How much of the conversation goes back to Claude each turn. */
const HISTORY = 80;
/** Records read at once, from the chips. */
const MAX_CHIPS = 4;

/** Text the agent may propose changes to, e.g. a box's output or the letter. */
export type AgentField = {
  key: string;
  label: string;
  value: string;
  /** Not shown to Claude or changed with propose_change: only the app's own tool changes it (e.g. a structured page). */
  hidden?: boolean;
};

/** A change an app's own tool works out, shown as a normal change card. */
export type ProposedChange = {
  recordId: string;
  field: string;
  after: string;
  summary?: string;
  /** How the card shows it, when the stored value isn't readable text. */
  beforeText?: string;
  afterText?: string;
};

/** An app's own tool, for changes text fields can't express (e.g. Operations' targeted page edits). */
export type AgentTool = {
  def: BetaToolUnion;
  run: (input: Record<string, unknown>) => Promise<{ result: string; change?: ProposedChange }>;
};

export type AgentRecord = {
  id: string;
  /** e.g. "Ann Test · L TKR". */
  label: string;
  /** A short line to tell records apart, e.g. "List Mon 4 Jan · MRN 1234567". */
  detail?: string;
};

export type AgentAdapter = {
  /** Key for the conversation: theatres, oncall, operations or clinic. */
  app: string;
  /** "Theatres" */
  appName: string;
  /** "patient", "operation page", "encounter". */
  recordWord: string;
  /** What this app is for and how to write for it (may read the app's own standing instructions). */
  instructions: string | (() => Promise<string>);
  /** Find records by name, MRN, operation or anything said. Empty query: the ones in use now. */
  search: (query: string) => Promise<AgentRecord[]>;
  /** Everything about one record, as text for Claude, and the text it may change. */
  read: (id: string) => Promise<{ record: AgentRecord; text: string; fields: AgentField[] } | null>;
  /** Save a changed field. Called only when the surgeon taps Apply or Undo. */
  write: (id: string, field: string, value: string) => Promise<void>;
  /** Optional: the app's own tools. */
  tools?: AgentTool[];
  /** Optional: record what each turn cost. */
  onUsage?: (model: string, usage: Anthropic.Beta.Messages.BetaUsage) => Promise<void> | void;
};

const DEFAULT_ABOUT =
  "You work for a consultant trauma and orthopaedic surgeon in the NHS (UK). Write in UK English: short, plain and clinical, the way a senior colleague would.";

/** The standing words that go before every request in all four apps (shared_settings: agent_about). */
async function about(db: SupabaseClient): Promise<string> {
  const { data } = await db.from("shared_settings").select("value").eq("key", "agent_about").maybeSingle();
  const v = (data as { value?: unknown } | null)?.value;
  return typeof v === "string" && v.trim() ? v.trim() : DEFAULT_ABOUT;
}

const uid = () => crypto.randomUUID();

const TOOLS: BetaToolUnion[] = [
  {
    name: "find_records",
    description:
      "Search this app's records by name, MRN, operation, date or anything the surgeon said. Returns ids and labels, most relevant first. An empty query lists the ones in use now (e.g. the coming list or the latest on-call). Use it when the surgeon asks about someone or something not in <looking_at>.",
    input_schema: { type: "object", properties: { query: { type: "string" } }, required: ["query"] },
  },
  {
    name: "open_record",
    description:
      "Read a record in full and put it above the input box, so the surgeon sees what you are now looking at. Use it once you are sure which record was meant. If two or more could be meant, use ask_which instead: never guess.",
    input_schema: {
      type: "object",
      properties: {
        id: { type: "string" },
        heard: { type: "string", description: "The surgeon's own words that pointed to it, e.g. \"Mrs Smith's knee\"." },
      },
      required: ["id", "heard"],
    },
  },
  {
    name: "read_record",
    description:
      "Read a record without putting it above the input box: for questions across several records (a list, a handover, who still needs what). To work on one record, use open_record.",
    input_schema: { type: "object", properties: { id: { type: "string" } }, required: ["id"] },
  },
  {
    name: "ask_which",
    description: "When more than one record could be meant, show them as buttons and stop. The surgeon's choice comes back as the next message.",
    input_schema: {
      type: "object",
      properties: {
        question: { type: "string" },
        ids: { type: "array", items: { type: "string" }, minItems: 2 },
      },
      required: ["question", "ids"],
    },
  },
  {
    name: "propose_change",
    description:
      "Propose new text for one field of a record (its fields are listed in <looking_at>). It is shown as a change card; nothing changes until the surgeon taps Apply. Give the complete new text of the field, keeping everything you were not asked to change exactly as it was. Use one call per field; several calls for several fields or records.",
    input_schema: {
      type: "object",
      properties: {
        record_id: { type: "string" },
        field: { type: "string", description: "The field's key." },
        new_text: { type: "string" },
        summary: { type: "string", description: "A few words on what changed, e.g. \"Added the tourniquet time\"." },
      },
      required: ["record_id", "field", "new_text", "summary"],
    },
  },
  {
    name: "write_draft",
    description:
      "Show something new the surgeon will paste or keep (a letter, an email, a kit request, a handover line) in a box with a copy button. Use it for anything meant to be copied, rather than writing it in your reply.",
    input_schema: {
      type: "object",
      properties: {
        title: { type: "string", description: "e.g. \"Letter to the GP\"." },
        text: { type: "string", description: "Markdown, or plain text when plain is true." },
        plain: { type: "boolean", description: "True for plain fields: emails, request lines." },
      },
      required: ["title", "text"],
    },
  },
];

const WEB: BetaToolUnion = { type: "web_search_20260209", name: "web_search", max_uses: 5 };

function rules(a: AgentAdapter, instructions: string): string {
  return `You are the agent inside ${a.appName}, one of the surgeon's four apps (Theatres, On Call, Operations, Clinic).

${instructions}

How you work:
- <looking_at> holds the ${a.recordWord}s above the input box: read them before answering. If it is empty you are in general mode: when the surgeon names someone or something, find it with find_records, then open_record it (or ask_which if more than one fits).
- The conversation runs on across ${a.recordWord}s. Lines like "Now looking at …" mark where the subject changed; answer about what is being looked at now.
- You never change anything yourself. To change text that exists, use propose_change (or this app's own edit tool, where it has one, for what that tool describes). To write something new, use write_draft. Nothing is sent, deleted or logged by you: for those, draft it and say which button in the app does it.
- Keep replies short. Say plainly when you could not do something or are not sure. Doses, timings and anything from general knowledge rather than the notes: say so and suggest checking.${"\n"}- Never put patient details into a web search.`;
}

/** The conversation so far, as plain turns for Claude. Cards become short notes of what happened. */
function historyMessages(items: AgentItem[]): BetaMessageParam[] {
  const out: BetaMessageParam[] = [];
  const add = (role: "user" | "assistant", text: string) => {
    const last = out[out.length - 1];
    if (last && last.role === role && typeof last.content === "string") last.content += `\n\n${text}`;
    else out.push({ role, content: text });
  };
  for (const it of items) {
    if (it.kind === "user") add("user", it.text);
    else if (it.kind === "text") it.text && add("assistant", it.text);
    else if (it.kind === "divider") add("user", `[${it.text}]`);
    else if (it.kind === "draft") add("assistant", `[Draft shown: ${it.label}]\n${it.text}`);
    else if (it.kind === "change")
      add("assistant", `[Proposed change to ${it.fieldLabel} · ${it.recordLabel}: ${it.summary ?? ""} (${it.state === "open" ? "not applied yet" : it.state})]`);
    else if (it.kind === "choice") add("assistant", `[Asked: ${it.text} ${it.options.map((o) => o.label).join(" / ")}]`);
  }
  // Claude's turns must start with the surgeon.
  while (out.length && out[0].role !== "user") out.shift();
  return out;
}

async function loadItems(db: SupabaseClient, app: string, limit = 400): Promise<AgentItem[]> {
  const { data, error } = await db
    .from(TABLE)
    .select("id, payload")
    .eq("app", app)
    .order("created_at", { ascending: false })
    .limit(limit);
  if (error) throw new Error(error.message);
  return ((data ?? []) as { id: string; payload: AgentItem }[]).reverse().map((r) => ({ ...r.payload, id: r.id }));
}

async function saveItems(db: SupabaseClient, app: string, items: AgentItem[]) {
  if (!items.length) return;
  const base = Date.now();
  const rows = items.map((it, i) => ({ id: it.id, app, kind: it.kind, payload: it, created_at: new Date(base + i).toISOString() }));
  const { error } = await db.from(TABLE).upsert(rows);
  if (error) throw new Error(error.message);
}

async function getItem(db: SupabaseClient, app: string, id: string): Promise<AgentItem | null> {
  const { data } = await db.from(TABLE).select("id, payload").eq("app", app).eq("id", id).maybeSingle();
  const row = data as { id: string; payload: AgentItem } | null;
  return row ? { ...row.payload, id: row.id } : null;
}

const fieldText = (fields: AgentField[]) =>
  fields
    .filter((f) => !f.hidden)
    .map((f) => `<field key="${f.key}" label="${f.label}">\n${f.value || "(empty)"}\n</field>`)
    .join("\n") || "(none: use this app's own tools to change it)";

const same = (a: string, b: string) => a.replace(/\s+/g, " ").trim() === b.replace(/\s+/g, " ").trim();

const Req = z.object({
  text: z.string().min(1).max(60_000),
  onScreen: z.object({ id: z.string(), label: z.string() }).nullable(),
  chips: z.array(z.object({ id: z.string(), label: z.string(), picked: z.boolean().optional(), extra: z.boolean().optional() })).max(12),
  web: z.boolean(),
});

const Apply = z.object({ id: z.string().uuid(), op: z.enum(["apply", "undo", "dismiss", "choose"]), option: z.string().optional() });

/** GET the conversation (or ?find= records for @ and +), POST a message (streams back), PATCH a card, DELETE to clear. */
export function agentRoute(db: () => SupabaseClient, adapter: AgentAdapter) {
  const GET = async (req: Request) => {
    const find = new URL(req.url).searchParams.get("find");
    try {
      if (find !== null) return Response.json(await adapter.search(find.trim()));
      return Response.json(await loadItems(db(), adapter.app));
    } catch (e) {
      return Response.json({ error: (e as Error).message }, { status: 500 });
    }
  };

  const DELETE = async () => {
    const { error } = await db().from(TABLE).delete().eq("app", adapter.app);
    if (error) return Response.json({ error: error.message }, { status: 500 });
    return Response.json({ ok: true });
  };

  /** Apply, undo or dismiss a change card; record a choice. Changes are checked against the text as it is now. */
  const PATCH = async (req: Request) => {
    const parsed = Apply.safeParse(await req.json().catch(() => null));
    if (!parsed.success) return Response.json({ error: "Invalid request" }, { status: 400 });
    const { id, op, option } = parsed.data as AgentApply;
    const item = await getItem(db(), adapter.app, id);
    if (!item) return Response.json({ error: "Not found" }, { status: 404 });
    let next: AgentItem = item;
    if (item.kind === "choice" && op === "choose") next = { ...item, chosen: option };
    else if (item.kind === "change") {
      if (op === "dismiss") next = { ...item, state: "dismissed" };
      else {
        const rec = await adapter.read(item.recordId);
        const current = rec?.fields.find((f) => f.key === item.field)?.value;
        if (current === undefined) return Response.json({ error: `The ${item.fieldLabel.toLowerCase()} is no longer there.` }, { status: 409 });
        if (op === "apply") {
          // Someone changed it after the agent read it: don't overwrite their work.
          if (!same(current, item.before)) next = { ...item, state: "stale" };
          else {
            await adapter.write(item.recordId, item.field, item.after);
            next = { ...item, state: "applied" };
          }
        } else if (op === "undo") {
          if (!same(current, item.after)) return Response.json({ error: `The ${item.fieldLabel.toLowerCase()} has changed since, so it can't be undone here.` }, { status: 409 });
          await adapter.write(item.recordId, item.field, item.before);
          next = { ...item, state: "open" };
        }
      }
    } else return Response.json({ error: "Nothing to do" }, { status: 400 });
    await saveItemInPlace(db(), adapter.app, next);
    return Response.json(next);
  };

  const POST = async (req: Request) => {
    const parsed = Req.safeParse(await req.json().catch(() => null));
    if (!parsed.success) return Response.json({ error: "Invalid request" }, { status: 400 });
    const body = parsed.data as AgentRequest;
    const key = process.env.ANTHROPIC_API_KEY;
    if (!key) return Response.json({ error: "No ANTHROPIC_API_KEY" }, { status: 503 });

    const encoder = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
      async start(controller) {
        // Keep going if the page closes, so the answer is saved either way.
        const send = (e: AgentEvent) => {
          try {
            controller.enqueue(encoder.encode(JSON.stringify(e) + "\n"));
          } catch {}
        };
        const made: AgentItem[] = [];
        const emit = (item: AgentItem) => {
          made.push(item);
          send({ type: "item", item });
        };
        try {
          await runTurn(db(), adapter, key, body, emit, send, made);
        } catch (err) {
          const text = err instanceof Anthropic.APIError ? `Claude couldn't answer (${err.status ?? "error"}). Try again.` : (err as Error).message;
          emit({ id: uid(), kind: "error", text });
        } finally {
          try {
            await saveItems(db(), adapter.app, made);
          } catch (e) {
            send({ type: "error", message: `Not saved: ${(e as Error).message}` });
          }
          send({ type: "done" });
          try {
            controller.close();
          } catch {}
        }
      },
    });
    return new Response(stream, { headers: { "Content-Type": "application/x-ndjson; charset=utf-8", "Cache-Control": "no-cache" } });
  };

  return { GET, POST, PATCH, DELETE };
}

async function saveItemInPlace(db: SupabaseClient, app: string, item: AgentItem) {
  const { error } = await db.from(TABLE).update({ payload: item }).eq("app", app).eq("id", item.id);
  if (error) throw new Error(error.message);
}

async function runTurn(
  db: SupabaseClient,
  adapter: AgentAdapter,
  apiKey: string,
  body: AgentRequest,
  emit: (item: AgentItem) => void,
  send: (e: AgentEvent) => void,
  made: AgentItem[],
) {
  const [standing, past, instructions] = await Promise.all([
    about(db),
    loadItems(db, adapter.app),
    typeof adapter.instructions === "function" ? adapter.instructions() : Promise.resolve(adapter.instructions),
  ]);

  // The question first, so it is saved even if Claude fails.
  emit({ id: uid(), kind: "user", text: body.text.trim() });

  let chips: AgentChip[] = body.chips.slice(0, MAX_CHIPS);
  const opened = new Map<string, Awaited<ReturnType<AgentAdapter["read"]>>>();
  const read = async (id: string) => {
    if (!opened.has(id)) opened.set(id, await adapter.read(id));
    return opened.get(id) ?? null;
  };

  const lookingAt = async () => {
    const blocks: string[] = [];
    for (const c of chips) {
      const r = await read(c.id);
      if (!r) continue;
      const fields = fieldText(r.fields);
      blocks.push(`<record id="${r.record.id}" label="${r.record.label}">\n${r.text}\n<fields>\n${fields}\n</fields>\n</record>`);
    }
    return blocks.length ? blocks.join("\n\n") : "(nothing: general mode)";
  };

  const today = new Date().toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long", year: "numeric", timeZone: "Europe/London" });
  const messages: BetaMessageParam[] = [
    ...historyMessages(past.slice(-HISTORY)),
    {
      role: "user",
      content: `<today>${today}</today>\n<on_screen>${body.onScreen ? body.onScreen.label : "nothing in particular"}</on_screen>\n<looking_at>\n${await lookingAt()}\n</looking_at>\n\n${body.text.trim()}`,
    },
  ];
  // Merge a leading user turn into the history's last user turn if both are user.
  for (let i = messages.length - 1; i > 0; i--) {
    if (messages[i].role === "user" && messages[i - 1].role === "user" && typeof messages[i - 1].content === "string") {
      messages[i - 1] = { role: "user", content: `${messages[i - 1].content as string}\n\n${messages[i].content as string}` };
      messages.splice(i, 1);
    }
  }

  const client = new Anthropic({ apiKey });
  const sources: AgentSource[] = [];
  let textId: string | null = null;
  let stop = false;

  for (let step = 0; step < 8 && !stop; step++) {
    const stream = client.beta.messages.stream({
      model: MODEL,
      max_tokens: 16000,
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      system: `${standing}\n\n${rules(adapter, instructions)}`,
      output_config: { effort: "medium" },
      tools: [...TOOLS, ...(adapter.tools ?? []).map((t) => t.def), ...(body.web ? [WEB] : [])],
      cache_control: { type: "ephemeral" },
      messages,
    });
    stream.on("text", (delta) => {
      if (!textId) {
        textId = uid();
        emit({ id: textId, kind: "text", text: "" });
      }
      const item = made.find((m) => m.id === textId);
      if (item && item.kind === "text") item.text += delta;
      send({ type: "delta", id: textId, text: delta });
    });
    const message = await stream.finalMessage();
    await adapter.onUsage?.(message.model, message.usage);
    if (message.stop_reason === "refusal") {
      emit({ id: uid(), kind: "error", text: "Claude declined to answer that." });
      break;
    }
    for (const b of message.content) {
      if (b.type === "web_search_tool_result" && Array.isArray(b.content))
        for (const r of b.content.slice(0, 3)) if (r.type === "web_search_result") sources.push({ title: r.title, url: r.url });
    }
    if (message.stop_reason === "pause_turn") {
      messages.push({ role: "assistant", content: message.content as BetaContentBlockParam[] });
      continue;
    }
    if (message.stop_reason !== "tool_use") break;

    const calls = message.content.filter((b): b is BetaToolUseBlock => b.type === "tool_use");
    messages.push({ role: "assistant", content: message.content as BetaContentBlockParam[] });
    const results: BetaContentBlockParam[] = [];
    for (const call of calls) {
      const input = (call.input ?? {}) as Record<string, unknown>;
      const result = (content: string, is_error = false) => results.push({ type: "tool_result", tool_use_id: call.id, content, is_error });
      // A card or line in between starts a new paragraph of text after it.
      const card = (item: AgentItem) => {
        textId = null;
        emit(item);
      };
      try {
        if (call.name === "find_records") {
          const found = await adapter.search(String(input.query ?? ""));
          result(found.length ? found.map((r) => `${r.id}: ${r.label}${r.detail ? ` (${r.detail})` : ""}`).join("\n") : "Nothing found.");
        } else if (call.name === "open_record") {
          const r = await read(String(input.id));
          if (!r) {
            result("No such record.", true);
            continue;
          }
          if (!chips.some((c) => c.id === r.record.id)) {
            chips = [{ id: r.record.id, label: r.record.label, picked: true }, ...chips.filter((c) => c.extra)].slice(0, MAX_CHIPS);
            send({ type: "chips", chips });
            card({ id: uid(), kind: "divider", text: `Now looking at ${r.record.label}${input.heard ? ` (from “${String(input.heard)}”)` : ""}` });
          }
          sources.push({ title: r.record.label });
          const fields = fieldText(r.fields);
          result(`<record id="${r.record.id}" label="${r.record.label}">\n${r.text}\n<fields>\n${fields}\n</fields>\n</record>`);
        } else if (call.name === "read_record") {
          const r = await read(String(input.id));
          if (!r) {
            result("No such record.", true);
            continue;
          }
          sources.push({ title: r.record.label });
          const fields = fieldText(r.fields);
          result(`<record id="${r.record.id}" label="${r.record.label}">\n${r.text}\n<fields>\n${fields}\n</fields>\n</record>`);
        } else if (call.name === "ask_which") {
          const ids = Array.isArray(input.ids) ? input.ids.map(String) : [];
          const options: AgentChip[] = [];
          for (const id of ids) {
            const r = await read(id);
            if (r) options.push({ id: r.record.id, label: r.record.detail ? `${r.record.label} · ${r.record.detail}` : r.record.label });
          }
          card({ id: uid(), kind: "choice", text: String(input.question ?? "Which one?"), options });
          result("Shown. Stop here: the surgeon's choice comes as the next message.");
          stop = true;
        } else if (call.name === "propose_change") {
          const r = await read(String(input.record_id));
          const field = r?.fields.find((f) => f.key === String(input.field) && !f.hidden);
          if (!r || !field) {
            result("No such record or field. Use the keys in <fields>.", true);
            continue;
          }
          const after = String(input.new_text ?? "");
          if (same(after, field.value)) {
            result("That is the same as the text now; nothing to change.", true);
            continue;
          }
          card({
            id: uid(),
            kind: "change",
            recordId: r.record.id,
            recordLabel: r.record.label,
            field: field.key,
            fieldLabel: field.label,
            before: field.value,
            after,
            summary: input.summary ? String(input.summary) : undefined,
            state: "open",
          });
          result("Shown as a change card. Nothing has changed: the surgeon decides. Don't repeat the text in your reply.");
        } else if (call.name === "write_draft") {
          card({ id: uid(), kind: "draft", label: String(input.title ?? "Draft"), text: String(input.text ?? ""), plain: input.plain === true });
          result("Shown in a box with a copy button. Don't repeat it in your reply.");
        } else {
          const own = adapter.tools?.find((t) => "name" in t.def && t.def.name === call.name);
          if (!own) {
            result(`Unknown tool ${call.name}`, true);
            continue;
          }
          const out = await own.run(input);
          if (out.change) {
            const ch = out.change;
            opened.delete(ch.recordId);
            const r = await read(ch.recordId);
            const field = r?.fields.find((f) => f.key === ch.field);
            if (!r || !field) {
              result("No such record or field.", true);
              continue;
            }
            if (same(field.value, ch.after)) {
              result("Those edits change nothing.", true);
              continue;
            }
            card({
              id: uid(),
              kind: "change",
              recordId: r.record.id,
              recordLabel: r.record.label,
              field: field.key,
              fieldLabel: field.label,
              before: field.value,
              after: ch.after,
              beforeText: ch.beforeText,
              afterText: ch.afterText,
              summary: ch.summary,
              state: "open",
            });
          }
          result(out.result);
        }
      } catch (e) {
        result((e as Error).message, true);
      }
    }
    messages.push({ role: "user", content: results });
  }

  if (sources.length) {
    const seen = new Set<string>();
    const unique = sources.filter((s) => !seen.has(s.url ?? s.title) && seen.add(s.url ?? s.title)).slice(0, 6);
    const last = [...made].reverse().find((m) => m.kind === "text");
    if (last && last.kind === "text") {
      last.sources = unique;
      send({ type: "patch", id: last.id, patch: { sources: unique } });
    }
  }
}
