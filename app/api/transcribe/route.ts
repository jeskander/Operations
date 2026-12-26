import { getSettings, listOperations } from "@/lib/data";
import { supabase } from "@/lib/supabase";
import { transcribeRoute } from "@/shared/transcribe";

export const maxDuration = 60;
export const dynamic = "force-dynamic";

/**
 * Shared dictation (shared/transcribe.ts), with this notebook's own words added: the kit,
 * techniques and consultants of the operation on screen, every consultant, and the page names.
 */
export const { GET, POST } = transcribeRoute({
  app: "operations",
  db: supabase,
  contextWords: async (currentId) => {
    const [ops, settings] = await Promise.all([listOperations(), getSettings()]);
    const cur = ops.find((o) => o.id === currentId);
    return [
      ...settings.vocab,
      ...(cur ? [...cur.content.kits.map((k) => k.name), ...cur.content.techniques.map((t) => t.name)] : []),
      ...ops.flatMap((o) => o.content.consultants.map((c) => c.name)),
      ...ops.map((o) => o.name),
    ];
  },
});
