import { auth } from "@/lib/auth";
import { authRoute, SIGN_IN_ROUTES } from "@/lib/oauth";

const handle = authRoute(auth.handler, SIGN_IN_ROUTES);
export { handle as GET, handle as POST };
