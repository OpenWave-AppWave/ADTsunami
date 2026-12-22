import { auth } from "@/lib/auth";
import { authRoute, OAUTH_ROUTES, SIGN_IN_ROUTES } from "@/lib/oauth";

const handle = authRoute(auth.handler, [...SIGN_IN_ROUTES, ...OAUTH_ROUTES]);
export { handle as GET, handle as POST };
