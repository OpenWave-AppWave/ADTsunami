import { mcp } from "@/lib/connect/mcp";

// Outside the proxy, like api/v1: `mcp` checks the key, the origin, the limit and the size of the body itself.
export { handle as DELETE, handle as GET, handle as POST };

const handle = (request: Request) => mcp.handle(request);
