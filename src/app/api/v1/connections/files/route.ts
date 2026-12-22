import { fileRoute } from "@/lib/connect/events";

// Parts of the call recordings a member sent to a connected Ocean app; signed like its events.
export const POST = (request: Request) => fileRoute(request);
