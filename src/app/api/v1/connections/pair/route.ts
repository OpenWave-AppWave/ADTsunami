import { pairRoute } from "@/lib/connect/events";

// Another Ocean app connecting with a code a member made here; outside the proxy (its matcher skips api/v1/).
export const POST = (request: Request) => pairRoute(request);
