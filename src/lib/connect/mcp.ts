import { z } from "zod";
import { scoreRules, winners } from "@/lib/ad-scores";
import { withoutQueryValues } from "@/lib/db";
import { createMcp, defineTool, personal, type Tool } from "@/lib/ocean/mcp";
import { type Answer, answerFacts } from "@/lib/ocean/answers";
import { pii, safe, text } from "@/lib/ocean/pii";
import type { Principal } from "@/lib/ocean/rest";
import { leadDetail } from "@/lib/leads";
import { authenticateGrant, oauthPossible, origin } from "@/lib/oauth-grants";
import { allow, secondsLeft } from "@/lib/rate-limit";
import { leadList, leadQuery, routes, toMinorUnits } from "./api";
import { authenticateKey } from "./keys";
import { leadSubjects, teamSubjects } from "./people";
import { propose, proposalParams, type Proposed } from "./proposals";
import { tokens } from "./tokens";

// `/api/mcp`: the API's reads as tools for AI clients. Each takes its data from the API route of the same thing, through
// that route's response schema, so a field nobody declared cannot leave here either.

const PER_MINUTE = 120;

// ---- Marking results

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const META_ID = /^\d{10,32}$/;
const TIME = /^\d{4}-\d{2}-\d{2}(T[\d:.]+Z)?$/;

/** Marks ids and dates, whose digits could pass for a phone or an IBAN; every other string stays unmarked, so it is searched. */
function facts(value: unknown, key = ""): unknown {
  if (typeof value === "string") return UUID.test(value) || ((key === "id" || key.endsWith("Id")) && META_ID.test(value)) || TIME.test(value) || key === "nextCursor" ? safe(value) : value;
  if (Array.isArray(value)) return value.map((item) => facts(item, key));
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, facts(v, k)]));
  return value;
}

const member = (name: string | null, id: string | null) => pii("OSOBA", name, id && `member:${id}`);

type LeadValue = { id: string; name: string | null; email: string | null; phone: string | null; crmRef: string | null; owner: { id: string; name: string | null } | null };
/** A lead's fields. The CRM link is left out: it often carries the person's name. */
function leadFacts<T extends LeadValue>({ name, email, phone, crmRef, owner, ...rest }: T) {
  return {
    ...(facts(rest) as object),
    name: pii("OSOBA", name, rest.id),
    email: pii("EMAIL", email, rest.id),
    phone: pii("TELEFON", phone, rest.id),
    owner: owner && { id: safe(owner.id), name: member(owner.name, owner.id) },
    hasCrmLink: crmRef !== null,
  };
}

// ---- Tools

type Result = { ok: true; value: unknown } | { ok: false; code: string };

/** What the API answers on a path to a key that may see personal data; the caller marks it. */
async function read(principal: Principal, path: string, params: object, query: object): Promise<Result> {
  const route = routes.find((r) => r.method === "GET" && r.path === path);
  if (!route) throw new Error("no such route");
  const result = await route.run({ principal, params, query: route.query?.parse(query), body: undefined, idempotencyKey: null });
  return result.ok ? { ok: true, value: route.response.parse(result.value) } : { ok: false, code: result.code };
}

/** A tool with the route's own filters as its input. */
function fromRoute(path: string, tool: { name: string; title: string; description: string }, personalFields?: (value: unknown) => object): Tool {
  const route = routes.find((r) => r.method === "GET" && r.path === path);
  const shape = (schema: unknown) => (schema instanceof z.ZodObject ? schema.shape : {});
  const params = shape(route?.params);
  return defineTool({
    ...tool,
    kind: "read",
    input: z.object({ ...params, ...shape(route?.query) }) as z.ZodObject & z.ZodType<Record<string, unknown>>,
    run: async ({ principal, input }) => {
      const entries = Object.entries(input).filter(([, value]) => value !== undefined);
      const result = await read(principal, path, Object.fromEntries(entries.filter(([key]) => key in params)), Object.fromEntries(entries.filter(([key]) => !(key in params))));
      if (!result.ok) return result;
      // Fields marked as personal never pass as they are: `personalFields` turns the ones worth having into tokens.
      return { ok: true, value: { ...(facts(route?.withoutPii.parse(result.value)) as object), ...personalFields?.(result.value) } };
    },
  });
}

const MONEY = "Amounts end in Minor: whole numbers in the currency's smallest unit (12345 PLN = 123.45 zł).";
const COMPLETE = "complete false: days of the period are missing for incompleteAdAccounts (start: not read back so far; end: the sync stopped). The figures leave those accounts out; when no other is left, spend is only a part and there is no cost to tell. Say so, and never divide spend by leads yourself: take costPerLeadMinor.";
const PERIOD = "Period: since and until (YYYY-MM-DD, both or neither, last 30 days by default).";
const SCOPE = "Give adAccountId for one ad account or currency for all tracked accounts in it.";

/** A tool that leaves a proposal for a member; one that replaces what the lead has also says which version it saw. */
function proposal(kind: Proposed["kind"], tool: { name: string; title: string; description: string }, versioned = false): Tool {
  return defineTool({
    ...tool,
    description: `${tool.description} A team member confirms it in ADTsunami before anything changes.${versioned ? " version is the one you read with get_lead." : ""}`,
    kind: "propose",
    input: z.object({ id: z.uuid(), ...(versioned && { version: z.number().int().min(1) }), ...proposalParams[kind].shape }) as z.ZodObject & z.ZodType<{ id: string; version?: number }>,
    subject: async ({ input }) => {
      const found = await leadDetail(input.id);
      return found && !found.lead.erasedAt ? [input.id] : null;
    },
    run: async ({ principal, input: { id, version, ...params } }) => {
      const made = await propose(principal, id, version ?? null, { kind, params } as Proposed);
      return made.ok ? { ok: true, value: { proposalId: made.id, url: new URL(`/approvals#${made.id}`, process.env.BETTER_AUTH_URL).href } } : made;
    },
  });
}

const tools: Tool[] = [
  fromRoute("/ad-accounts", { name: "list_ad_accounts", title: "Ad accounts", description: "The team's Meta ad accounts with their currency and last sync. Start here to get ids." }),
  fromRoute("/stats", { name: "get_stats", title: "Results of a period", description: `Spend, leads, meetings, sales and their costs. Costs and roas count leads of forms only: otherGoalsSpendMinor went to something else and is no part of them, so spend divided by leads is not the cost per lead. ${COMPLETE} includeOrganic adds the organic leads of all Pages, which cost nothing and are no part of costs. ${SCOPE} ${PERIOD} ${MONEY}` }),
  fromRoute("/stats/trend", { name: "get_trend", title: "Results per day", description: `Spend and leads of each day; spendMinor is null on a day that was not read, which is not zero. ${COMPLETE} ${SCOPE} ${PERIOD} ${MONEY}` }),
  fromRoute("/stats/breakdown", { name: "get_breakdown", title: "Results by campaign, ad set, ad or creative", description: `The 200 objects with the highest spend. ${COMPLETE} ${SCOPE} ${PERIOD} ${MONEY}` }),
  fromRoute("/ad-accounts/{id}/analysis", {
    name: "get_ad_analysis",
    title: "Ad analysis with verdicts",
    description: `One ad account (id) judged by the team's own rules: lane scale, watch, stop or unknown (not enough data, reason otherGoal: it is not for leads of our forms, or reason leadsUnread: some of its leads may not have reached us, so having few is no verdict, or reason changed: the ad was edited or switched on within the period, so its figures are of two versions, or reason daysMissing: days of the period are missing, complete is false and there are no costs), with the reasons and the cost per lead they compare with (basis; maxCostPerLeadMinor of an item instead, when its campaign has its own maximum). roasLeads is the amounts of won leads (revenueMinor) divided by spend, roasMeta what Meta attributes to the ads (purchaseValueMinor) divided by spend. purchases, purchaseValueMinor and roasMeta are null when Meta reported no purchase, or when days of the period are missing: never say which. outboundClicks is null when days are missing. roasLeads is null when days or leads are missing, when the item is not for leads of our forms, when no won lead has an amount in the account's currency, or without spend. ${PERIOD} ${MONEY}`,
  }),
  fromRoute("/alerts", { name: "list_alerts", title: "Open alerts", description: "Alerts of the team's rules that are open now, with the value and the threshold." }),
  fromRoute(
    "/changes",
    { name: "list_changes", title: "Change history", description: "Changes ADTsunami made in ad accounts, newest first: statuses, budgets, published ads, edited settings, copies and removals. For field edit, before and after are JSON texts with the settings that changed; for copy, after is the copy's name. Continue with cursor = nextCursor." },
    (value) => ({ items: (value as { items: { memberName: string | null }[] }).items.map(({ memberName, ...change }) => ({ ...(facts(change) as object), member: member(memberName, null) })) })
  ),
  defineTool({
    name: "list_winners",
    title: "Winning ads",
    description: `Ads clearly cheaper per lead than their account's average, best first (up to 100), without those over their campaign's own maximum and accounts with days missing. tired: the creative wears out. ${MONEY}`,
    kind: "read",
    input: z.object({ adAccountId: z.string().regex(/^\d{1,32}$/).optional(), includeTired: z.boolean().default(true) }),
    run: async ({ input }) => {
      const { windowDays } = await scoreRules();
      const rows = await winners({ accountId: input.adAccountId ?? null, includeTired: input.includeTired, windowDays });
      const items = rows.slice(0, 100).map((r) => ({
        adId: r.adId,
        name: r.name,
        adAccountId: r.accountId,
        currency: r.currency,
        costPerLeadMinor: toMinorUnits(r.cpl, r.currency),
        accountCostPerLeadMinor: toMinorUnits(r.baselineCpl, r.currency),
        costPerQualifiedMinor: toMinorUnits(r.cpq, r.currency),
        leads: r.leads,
        qualified: r.qualified,
        frequency: r.frequency,
        tired: r.tired,
      }));
      return { ok: true, value: facts({ windowDays, total: rows.length, items }) };
    },
  }),
  defineTool({
    name: "find_leads",
    title: "Find leads",
    description: `Leads, newest first, by stage, ad account, campaign or date. To find a person give their whole name, email or phone, or its token: parts of them find nothing. Continue with cursor = nextCursor. ${MONEY}`,
    kind: "read",
    input: z.object({ ...leadQuery.shape, limit: z.number().int().min(1).max(50).default(25), name: personal(z.string().max(500)).optional(), email: personal(z.string().max(500)).optional(), phone: personal(z.string().max(500)).optional() }),
    run: async ({ input: { name, email, phone, ...query } }) => {
      const result = await leadList(query, { name, email, phone });
      return result.ok ? { ok: true, value: { items: result.value.items.map(leadFacts), nextCursor: result.value.nextCursor && safe(result.value.nextCursor) } } : { ok: false, code: result.code };
    },
  }),
  defineTool({
    name: "get_lead",
    title: "One lead",
    description: `A lead (id) with its form answers and history: stages, notes, contacts. ${MONEY}`,
    kind: "read",
    input: z.object({ id: z.uuid() }),
    run: async ({ principal, input }) => {
      const result = await read(principal, "/leads/{id}", { id: input.id }, {});
      if (!result.ok) return result;
      const { answers, history, ...lead } = result.value as LeadValue & {
        answers: Answer[];
        history: { text: string | null; author: { id: string | null; memberName: string | null } | null }[];
      };
      const subjects = [...leadSubjects({ ...lead, answers }), ...(await teamSubjects())];
      return {
        ok: true,
        value: {
          ...leadFacts(lead),
          answers: answers.map((a) => answerFacts(a, lead.id, subjects)),
          history: history.map(({ text: written, author, ...event }) => {
            const { memberName, ...by } = author ?? { memberName: null, id: null };
            return { ...(facts(event) as object), author: author && { ...(facts(by) as object), memberName: member(memberName, by.id) }, text: text(written, subjects) };
          }),
        },
      };
    },
  }),
  proposal("note", { name: "propose_note", title: "Propose a note", description: "A note for the lead's history." }),
  proposal("contact", { name: "propose_contact", title: "Propose logging a contact", description: "A call, email, message or meeting that took place; a new lead moves to contacted." }),
  proposal("follow_up", { name: "propose_follow_up", title: "Propose the next contact", description: "When to contact the lead next (UTC, ISO 8601), or null to clear it." }, true),
  proposal("stage", { name: "propose_stage", title: "Propose a stage", description: `A new stage; meeting_booked needs meetingAt, won may carry valueMinor with currency. ${MONEY}` }, true),
];

export const mcp = createMcp({
  name: "ADTsunami",
  version: "1",
  origin: origin(),
  instructions: "ADTsunami runs Meta lead ads and the first line of lead handling: ad results, verdicts on ads, alerts and leads. Changes to leads are proposals: tell the user to confirm them under To confirm.",
  // Database errors carry the query's values: they stop here.
  tools: tools.map((tool) => ({ ...tool, run: (context: never) => withoutQueryValues((tool.run as (c: never) => Promise<Result>)(context)) }) as Tool),
  oauth: oauthPossible() ? { metadataUrl: `${origin()}/.well-known/oauth-protected-resource/api/mcp`, origins: ["https://claude.ai", "https://claude.com", "https://chatgpt.com"] } : undefined,
  authenticate: (request) => withoutQueryValues((async () => (await authenticateKey(request)) ?? (await authenticateGrant(request)))()),
  limit: ({ id }) => (allow(`mcp:${id}`, PER_MINUTE, 60_000) ? { ok: true } : { ok: false, retryAfterS: secondsLeft(`mcp:${id}`) }),
  pii: tokens,
  onError: (tool, error) => console.error(`mcp: ${tool} failed (${error instanceof Error ? error.name : "unknown"})`),
});
