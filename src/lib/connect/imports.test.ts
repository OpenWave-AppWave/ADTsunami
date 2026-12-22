import { globSync, readFileSync } from "node:fs";
import { expect, it } from "vitest";

// Constitution IV: no way from the API, MCP or a connected app to ad account writes, goals, rules, autopilot, erasure,
// settings, members or secrets. Everything these folders take from the app is listed here by name.
const ALLOWED: Record<string, string[]> = {
<<<<<<< HEAD
  "@/db/schema": ["accountEvent", "ad", "apiKey", "appConnection", "campaign", "connectionCode", "erasureRequest", "externalRef", "lead", "leadEvent", "leadRecording", "oceanInbox", "oceanOutbox", "oceanProposal", "piiToken", "piiTokenRef", "session", "user", "AD_CHANGE_ACTORS", "AD_CHANGE_FIELDS", "AD_CHANGE_OBJECTS", "AD_CHANGE_STATES", "CONTACT_KINDS", "LEAD_EVENT_TYPES", "LEAD_STAGES", "ORIGIN_KINDS", "PEER_APPS", "PROPOSAL_KINDS"],
=======
  "@/db/schema": ["accountEvent", "ad", "apiKey", "appConnection", "campaign", "connectionCode", "erasureRequest", "externalRef", "lead", "leadEvent", "oauthGrant", "oceanInbox", "oceanOutbox", "oceanProposal", "piiToken", "piiTokenRef", "session", "user", "AD_CHANGE_ACTORS", "AD_CHANGE_FIELDS", "AD_CHANGE_OBJECTS", "AD_CHANGE_STATES", "CONTACT_KINDS", "LEAD_EVENT_TYPES", "LEAD_STAGES", "ORIGIN_KINDS", "PEER_APPS", "PROPOSAL_KINDS"],
>>>>>>> origin/main
  "@/lib/db": ["db", "withoutQueryValues"],
  "@/lib/team": ["actorIsActive", "closeProposalsOf", "isUniqueViolation"],
  // Keys for fingerprints; the rest is for tokens.ts alone (below).
  "@/lib/secrets": ["derivedKeys"],
  // The assistants members signed in: only whose token it is, never ending or making one.
  "@/lib/oauth-grants": ["authenticateGrant"],
  "@/lib/jobs": ["queueOceanEvents"],
  "@/lib/recordings": ["FINAL_ERRORS", "readRange", "recordingFile", "recordingHash"],
  "@/lib/rate-limit": ["allow", "clientIp", "secondsLeft"],
  // Checks the addresses of the other apps (peer.ts).
  "@/lib/net-guard": ["resolvePublicHost"],
  "@/lib/report-period": ["DEFAULT_TEAM_TIME_ZONE", "localTime"],
  "@/lib/ad-accounts": ["accountDetail", "listAccounts"],
  "@/lib/ad-analysis": ["adAnalysis", "ANALYSIS_LEVELS", "parseAnalysisFilters", "ROW_LIMIT"],
  "@/lib/ad-changes": ["changeHistory"],
  "@/lib/ad-scores": ["scoreRules", "winners"],
  "@/lib/ad-verdict": ["LANES"],
  "@/lib/alerts": ["openAlerts"],
  "@/lib/leads": ["addNote", "leadDetail", "leadsAfter", "logContact", "resolved", "setFollowUp", "updateLead"],
  "@/lib/stats": ["breakdown", "daysBetween", "LEVELS", "periodTotals", "presetPeriod", "ratios", "showRate", "statsScopes", "trend"],
};
// The token store and the connections encrypt and decrypt their own values, bound to their row; nobody else here
// touches a secret.
const ONLY_HERE: Record<string, Record<string, string[]>> = {
  "src/lib/connect/tokens.ts": { "@/lib/secrets": ["decryptSecret", "encryptSecret"] },
  "src/lib/connect/connections.ts": { "@/lib/secrets": ["decryptSecret", "encryptSecret"] },
};
const OWN = /^(\.\.?\/|@\/lib\/ocean\/|@\/lib\/connect\/|zod$|drizzle-orm|node:crypto$)/;

it("the API reaches only the listed functions", () => {
  const files = globSync(["src/lib/connect/**/*.ts", "src/app/api/v1/**/*.ts", "src/app/api/mcp/**/*.ts"]).filter((f) => !f.endsWith(".test.ts"));
  expect(files.length).toBeGreaterThan(3);
  const unexpected: string[] = [];
  for (const file of files) {
    const source = readFileSync(file, "utf8");
    if (/\bimport\s*\(|\brequire\s*\(|\bexport\b[^;]*?\bfrom\s*"/.test(source)) unexpected.push(`${file}: use a plain import`);
    for (const [, typeOnly, names, from] of source.matchAll(/^import\s+(type\s+)?([^;]*?)\s+from\s+"([^"]+)";/gm)) {
      if (typeOnly || OWN.test(from)) continue;
      const taken = /^\{([^}]*)\}$/.exec(names)?.[1].split(",").map((n) => n.trim()).filter((n) => n && !n.startsWith("type ")) ?? [names];
      for (const name of taken) if (![...(ALLOWED[from] ?? []), ...(ONLY_HERE[file]?.[from] ?? [])].includes(name.split(" as ")[0])) unexpected.push(`${file}: ${name} from ${from}`);
    }
  }
  expect(unexpected).toEqual([]);
});
