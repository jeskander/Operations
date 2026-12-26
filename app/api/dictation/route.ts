import { supabase } from "@/lib/supabase";
import { dictationRoute } from "@/shared/transcribe";

export const dynamic = "force-dynamic";

/** Settings → Dictation: the shared word list and the clean-up switch. */
export const { GET, PUT } = dictationRoute(supabase);
