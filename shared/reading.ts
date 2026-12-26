/*
 * Server side of the shared file reading (canonical copy in Theatres): every input box takes
 * screenshots, photos, Word, PDF and text the same way. app/api/read/route.ts in each app is one
 * line over readRoute. Screenshots and photos: Tesseract first (free and fast), Claude when that
 * reading looks poor. PDFs: Claude. Word: mammoth. Every app reads them the same way.
 * Needs tesseract.js and mammoth, with tesseract.js in serverExternalPackages and its files traced
 * into /api/read (next.config.ts).
 */

import os from "os";

const MODEL = "claude-sonnet-5-6";

const SYSTEM = `You transcribe clinical screenshots, photos and documents (EPR, handover and theatre lists, letters, referral notes, notes).
Output plain text only, with no commentary. Transcribe all legible text verbatim, keeping line breaks and list structure. Write a table one row per line with " | " between cells, keeping the header row. Write [illegible] for anything unreadable. Never add anything that isn't visible.`;

export type ReadKind = "image" | "docx" | "pdf" | "txt";
type ImageType = "image/jpeg" | "image/png" | "image/gif" | "image/webp";
const IMAGE_TYPES: ImageType[] = ["image/jpeg", "image/png", "image/gif", "image/webp"];

async function claudeRead(block: unknown, ask: string): Promise<string> {
  const key = process.env.ANTHROPIC_API_KEY;
  if (!key) throw new Error("Reading files isn't set up: add ANTHROPIC_API_KEY in Vercel.");
  const res = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: { "x-api-key": key, "anthropic-version": "2023-06-01", "content-type": "application/json" },
    body: JSON.stringify({ model: MODEL, max_tokens: 16000, system: SYSTEM, messages: [{ role: "user", content: [block, { type: "text", text: ask }] }] }),
  });
  const body = (await res.json().catch(() => null)) as { content?: { type: string; text?: string }[]; stop_reason?: string; error?: { message?: string } } | null;
  if (!res.ok) throw new Error(body?.error?.message ?? `Couldn't read it (${res.status})`);
  if (body?.stop_reason === "max_tokens") throw new Error("it's too long to read in one go. Add it in parts.");
  return (body?.content ?? []).map((b) => (b.type === "text" ? (b.text ?? "") : "")).join("").trim();
}

export const claudeReadImage = (mediaType: ImageType, base64: string) =>
  claudeRead({ type: "image", source: { type: "base64", media_type: mediaType, data: base64 } }, "Transcribe all the text in this image.");

export const claudeReadPdf = (base64: string) =>
  claudeRead({ type: "document", source: { type: "base64", media_type: "application/pdf", data: base64 } }, "Transcribe all the text in this document.");

// ---------- Screenshots: Tesseract first, Claude when its reading is poor ----------

/** Page confidence (0–100) required to accept Tesseract without Claude. */
const MIN_CONFIDENCE = 72;
/** Minimum trimmed characters for a usable reading. */
const MIN_CHARS = 40;
/** Share of non-space characters that must be letters or digits. */
const MIN_ALNUM_RATIO = 0.45;

type Recognise = (image: Buffer) => Promise<{ data: { text?: string; confidence?: number } }>;
let worker: Promise<{ recognize: Recognise }> | null = null;
let chain: Promise<unknown> = Promise.resolve();

function tesseract() {
  // Language data is fetched once and cached in /tmp, the only writable place on Vercel.
  worker ??= import("tesseract.js")
    .then(({ createWorker }) => createWorker("eng", 1, { cachePath: os.tmpdir() }) as unknown as Promise<{ recognize: Recognise }>)
    .catch((e) => {
      worker = null;
      throw e;
    });
  return worker;
}

/** One worker isn't safe to use concurrently, so readings queue. */
function recognise(image: Buffer) {
  const run = chain.then(async () => (await tesseract()).recognize(image));
  chain = run.catch(() => undefined);
  return run;
}

function acceptable(text: string, confidence: number): boolean {
  const chars = text.replace(/\s+/g, "");
  if (text.trim().length < MIN_CHARS || confidence < MIN_CONFIDENCE || !chars.length) return false;
  const alnum = [...chars].filter((c) => /[A-Za-z0-9]/.test(c)).length;
  return alnum / chars.length >= MIN_ALNUM_RATIO;
}

export async function readImage(mediaType: ImageType, base64: string): Promise<string> {
  try {
    const { data } = await recognise(Buffer.from(base64, "base64"));
    const text = (data.text ?? "").replace(/\n{3,}/g, "\n\n").trim();
    if (acceptable(text, data.confidence ?? 0)) return text;
  } catch {
    // Tesseract unavailable or failed: Claude reads it.
  }
  return claudeReadImage(mediaType, base64);
}

const decode = (s: string) =>
  s
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)));

const stripTags = (s: string) => s.replace(/<br\s*\/?>/gi, "\n").replace(/<[^>]+>/g, "");

/** Word's HTML into lines of text, a table one row per line with " | " between cells. */
function htmlToText(html: string): string {
  const rows = html.replace(/<tr[^>]*>([\s\S]*?)<\/tr>/gi, (_row, inner: string) => {
    const cells = [...inner.matchAll(/<t[dh][^>]*>([\s\S]*?)<\/t[dh]>/gi)].map((m) =>
      stripTags(m[1].replace(/<\/(p|li)>/gi, "\n"))
        .split("\n")
        .map((l) => l.trim())
        .filter(Boolean)
        .join("; "),
    );
    return `<p>${cells.join(" | ")}</p>`;
  });
  return decode(stripTags(rows.replace(/<li[^>]*>/gi, "- ").replace(/<\/(p|h[1-6]|li|table)>/gi, "\n")))
    .split("\n")
    .map((l) => l.replace(/[ \t]+/g, " ").trim())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

async function readWord(base64: string): Promise<string> {
  const mammoth = (await import("mammoth")).default;
  const { value } = await mammoth.convertToHtml({ buffer: Buffer.from(base64, "base64") });
  return htmlToText(value);
}

/** POST { kind, mediaType?, data } → { text }. The same in every app. */
export function readRoute() {
  const POST = async (req: Request) => {
    const body = (await req.json().catch(() => null)) as { kind?: ReadKind; mediaType?: string; data?: string } | null;
    const data = body?.data;
    if (!body || !data) return Response.json({ error: "Nothing to read" }, { status: 400 });
    try {
      let text: string;
      if (body.kind === "image") {
        const type = IMAGE_TYPES.find((t) => t === body.mediaType);
        if (!type) return Response.json({ error: "Use a JPEG, PNG, GIF or WebP image." }, { status: 400 });
        text = await readImage(type, data);
      } else if (body.kind === "pdf") text = await claudeReadPdf(data);
      else if (body.kind === "docx") text = await readWord(data);
      else if (body.kind === "txt") text = Buffer.from(data, "base64").toString("utf8").trim();
      else return Response.json({ error: "This kind of file can't be read. Use Word, PDF, text or an image." }, { status: 400 });
      return Response.json({ text });
    } catch (e) {
      return Response.json({ error: (e as Error).message }, { status: 502 });
    }
  };
  return { POST };
}
