import { api } from "@/lib/connect/api";

// Outside the proxy (its matcher skips api/v1/): `api` checks the key, the limit and the size of the body itself.
export { handle as GET, handle as PATCH, handle as POST };

const handle = (request: Request) => api.handle(request);
