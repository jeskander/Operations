import { operationsAgent } from "@/lib/agent";
import { supabase } from "@/lib/supabase";
import { agentRoute } from "@/shared/agent-server";

export const runtime = "nodejs";
export const maxDuration = 300;
export const dynamic = "force-dynamic";

/** The shared agent: its running conversation, messages (streamed back), and Apply / Undo on its cards. */
export const { GET, POST, PATCH, DELETE } = agentRoute(supabase, operationsAgent);
