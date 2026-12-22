import { auth } from "@/lib/auth";
import { wellKnown } from "@/lib/oauth";

// Where an AI assistant learns how to sign in to /api/mcp.
export const GET = wellKnown(auth.handler);
export const dynamic = "force-dynamic";
