import type { SupabaseClient } from "@supabase/supabase-js";
import { SPECIALTY_TERMS, transcriptionPrompt } from "./vocab";

/*
 * Server side of the shared dictation (canonical copy in Theatres). Each app's
 * app/api/transcribe/route.ts and app/api/dictation/route.ts are one line each over these.
 *
 * Speech to text is OpenAI's gpt-4o-transcribe, steered with the shared word list. The optional
 * clean-up (Settings → Dictation, off by default) has Claude Haiku fix misheard terms only.
 * Audio is passed straight through and never stored.
 */

const SPEECH_MODEL = "gpt-4o-transcribe";
const CLEANUP_MODEL = "claude-haiku-5-5";
const TABLE = "shared_settings";

export type DictationSettings = {
  /** The surgeon's own words, one per entry, shared by all four apps. */
  words: string[];
  /** Have Claude fix misheard terms after the speech model. */
  cleanup: boolean;
};

export const DEFAULT_DICTATION: DictationSettings = { words: [], cleanup: false };

export async function getDictationSettings(db: SupabaseClient): Promise<DictationSettings> {
  const { data, error } = await db.from(TABLE).select("key, value").in("key", ["dictation_words", "dictation_cleanup"]);
  if (error) throw new Error(error.message);
  const map = new Map((data ?? []).map((r: { key: string; value: unknown }) => [r.key, r.value]));
  const words = map.get("dictation_words");
  return {
    words: Array.isArray(words) ? words.filter((w): w is string => typeof w === "string") : [],
    cleanup: map.get("dictation_cleanup") === true,
  };
}

export async function saveDictationSettings(db: SupabaseClient, next: Partial<DictationSettings>): Promise<DictationSettings> {
  const rows: { key: string; value: unknown; updated_at: string }[] = [];
  const now = new Date().toISOString();
  if (next.words) rows.push({ key: "dictation_words", value: [...new Set(next.words.map((w) => w.trim()).filter(Boolean))], updated_at: now });
  if (typeof next.cleanup === "boolean") rows.push({ key: "dictation_cleanup", value: next.cleanup, updated_at: now });
  if (rows.length) {
    const { error } = await db.from(TABLE).upsert(rows);
    if (error) throw new Error(error.message);
  }
  return getDictationSettings(db);
}

/** Fix the speech model's mishearings of clinical terms, changing nothing else. Returns the text unchanged on any doubt. */
async function cleanUp(text: string, words: string[]): Promise<string> {
  const key = process.env.ANTHROPIC_API_KEY;
  if (!key || !text.trim()) return text;
  const res = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: { "x-api-key": key, "anthropic-version": "2023-06-01", "content-type": "application/json" },
    body: JSON.stringify({
      model: CLEANUP_MODEL,
      max_tokens: 4000,
      system: `You correct speech-to-text transcripts dictated by a UK trauma & orthopaedic surgeon.
Fix only words the speech model misheard: surgical, anatomical, implant, instrument, suture, drug and eponym names, and abbreviations (e.g. "mono creel" → "Monocryl", "ethel bond" → "Ethibond", "vicar ill" → "Vicryl", "home man" → "Hohmann", "tea x a" → "TXA", "2 o vicryl" → "2-0 Vicryl", "k wire" → "K-wire"). Use the vocabulary list, which holds this surgeon's own words first.
Keep everything else exactly as spoken: same words, order and meaning. Don't summarise, tidy, reword or add anything. Fix obvious punctuation only. British spelling.
Reply with the corrected transcript only.`,
      messages: [{ role: "user", content: `<vocabulary>\n${words.join(", ")}\n</vocabulary>\n\n<transcript>\n${text}\n</transcript>` }],
    }),
  });
  if (!res.ok) return text;
  const body = (await res.json().catch(() => null)) as { content?: { type: string; text?: string }[] } | null;
  const out = (body?.content ?? []).map((b) => (b.type === "text" ? (b.text ?? "") : "")).join("").trim();
  // Guard against anything other than a corrected transcript coming back.
  return out && out.length > text.length * 0.6 && out.length < text.length * 1.6 ? out.replace(/^<transcript>\s*|\s*<\/transcript>$/g, "") : text;
}

type RouteOptions = {
  /** theatres, oncall, operations or clinic: picks the style of the prompt. */
  app: string;
  db: () => SupabaseClient;
  /** Extra words from what's on screen, e.g. the operation's kit. Sent as form field "context". */
  contextWords?: (context: string | null) => Promise<string[]>;
};

/** GET says whether AI dictation is set up; POST transcribes one piece of audio. */
export function transcribeRoute({ app, db, contextWords }: RouteOptions) {
  const GET = () => Response.json({ ready: !!process.env.OPENAI_API_KEY });

  const POST = async (req: Request) => {
    const key = process.env.OPENAI_API_KEY;
    if (!key) return Response.json({ error: "AI dictation isn't set up: add OPENAI_API_KEY in Vercel." }, { status: 503 });

    const form = await req.formData().catch(() => null);
    const audio = form?.get("audio");
    if (!(audio instanceof Blob) || !audio.size) return Response.json({ error: "No audio" }, { status: 400 });
    const previous = form?.get("previous");
    const context = form?.get("context");

    let settings = DEFAULT_DICTATION;
    let extra: string[] = [];
    try {
      [settings, extra] = await Promise.all([
        getDictationSettings(db()),
        contextWords ? contextWords(typeof context === "string" ? context : null) : Promise.resolve([]),
      ]);
    } catch {
      // Transcribe with the built-in words rather than fail.
    }
    const own = [...settings.words, ...extra];

    const out = new FormData();
    out.append("file", audio, (audio as File).name || "dictation.webm");
    out.append("model", SPEECH_MODEL);
    out.append("language", "en");
    // The end of what was said just before keeps a long dictation flowing across pieces.
    const before = typeof previous === "string" ? previous.slice(-400) : "";
    out.append("prompt", before ? `${transcriptionPrompt(app, own, 1300)} ${before}` : transcriptionPrompt(app, own));
    out.append("response_format", "json");

    const res = await fetch("https://api.openai.com/v1/audio/transcriptions", {
      method: "POST",
      headers: { Authorization: `Bearer ${key}` },
      body: out,
    });
    const body = (await res.json().catch(() => null)) as { text?: string; error?: { message?: string } } | null;
    if (!res.ok) return Response.json({ error: body?.error?.message ?? `Transcription failed (${res.status})` }, { status: 502 });
    const raw = body?.text ?? "";
    if (!settings.cleanup) return Response.json({ text: raw });
    try {
      return Response.json({ text: await cleanUp(raw, [...own, ...SPECIALTY_TERMS]) });
    } catch {
      return Response.json({ text: raw });
    }
  };

  return { GET, POST };
}

/** GET and PUT the shared dictation settings: { words, cleanup }. */
export function dictationRoute(db: () => SupabaseClient) {
  const GET = async () => {
    try {
      return Response.json({ ...(await getDictationSettings(db())), ready: !!process.env.OPENAI_API_KEY });
    } catch (e) {
      return Response.json({ error: (e as Error).message }, { status: 500 });
    }
  };
  const PUT = async (req: Request) => {
    const body = (await req.json().catch(() => null)) as Partial<DictationSettings> | null;
    if (!body) return Response.json({ error: "Nothing to save" }, { status: 400 });
    try {
      return Response.json(await saveDictationSettings(db(), { words: Array.isArray(body.words) ? body.words.map(String) : undefined, cleanup: body.cleanup }));
    } catch (e) {
      return Response.json({ error: (e as Error).message }, { status: 500 });
    }
  };
  return { GET, PUT };
}
