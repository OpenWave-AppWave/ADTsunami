import { auth } from "@/lib/auth";
import { authRoute, OAUTH_ROUTES, SIGN_IN_ROUTES } from "@/lib/oauth";
import { countFairly } from "@/lib/sign-in-guard";

const handle = authRoute(countFairly(auth.handler), [...SIGN_IN_ROUTES, ...OAUTH_ROUTES]);
export { handle as GET, handle as POST };
