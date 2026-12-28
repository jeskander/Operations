import { describeError, rewritePassage } from "@/lib/claude";
import { getOperation, getSettings } from "@/lib/data";
import { cleanNote, contentToNote } from "@/lib/note";

export const maxDuration = 120;

type Ctx = { params: Promise<{ id: string }> };

/** Ask on a selected passage of the note: Claude's rewrite of it. Nothing is saved until it's accepted. */
export async function POST(req: Request, { params }: Ctx) {
  const body = (await req.json().catch(() => null)) as { html?: string; instruction?: string } | null;
  const instruction = body?.instruction?.trim();
  const passage = body?.html?.trim();
  if (!instruction || !passage) return Response.json({ error: "Select some text and say what to change" }, { status: 400 });
  const [op, settings] = await Promise.all([getOperation((await params).id), getSettings()]);
  if (!op) return Response.json({ error: "Not found" }, { status: 404 });
  try {
    const note = op.content.note || contentToNote(op.content, op.content.consultants);
    const html = await rewritePassage(passage.slice(0, 40000), instruction, op.name, note, settings.instructions);
    return Response.json({ html: cleanNote(html) });
  } catch (err) {
    return Response.json({ error: describeError(err) }, { status: 502 });
  }
}
