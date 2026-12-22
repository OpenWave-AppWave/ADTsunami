import { eventRoute } from "@/lib/connect/events";

// Signed events of a connected Ocean app; outside the proxy (its matcher skips api/v1/).
export const POST = (request: Request) => eventRoute(request);
