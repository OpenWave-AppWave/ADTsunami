import { accountDetail, syncState } from "@/lib/ad-accounts";
import { memberForRead, unauthorized } from "@/lib/api-auth";
import { withoutQueryValues } from "@/lib/db";

/** How far an account's sync is, for the pages that wait for it (`RefreshOnChange`): one short text that changes with it. */
export async function GET(request: Request, { params }: RouteContext<"/api/accounts/[id]/sync">) {
  if (!(await memberForRead(request))) return unauthorized();
  const { id } = await params;
  const account = /^\d{1,32}$/.test(id) ? await withoutQueryValues(accountDetail(id)) : null;
  return Response.json({ state: account && syncState(account) }, { headers: { "Cache-Control": "private, no-store" } });
}
