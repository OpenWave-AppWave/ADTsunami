import { globSync, readFileSync } from "node:fs";
import { expect, it } from "vitest";

// Constitution IV: no way from the API, MCP or a connected app to ad account writes, goals, rules, autopilot, erasure,
// settings, members or secrets. Everything these folders take from the app is listed here by name.
const ALLOWED: Record<string, string[]> = {
  "@/db/schema": ["accountEvent", "ad", "apiKey", "appConnection", "campaign", "connectionCode", "externalRef", "lead", "leadEvent", "leadRecording", "mcpRead", "oceanInbox", "oceanOutbox", "piiToken", "piiTokenRef", "session", "user", "AD_CHANGE_ACTORS", "AD_CHANGE_FIELDS", "AD_CHANGE_OBJECTS", "AD_CHANGE_STATES", "CONTACT_KINDS", "LEAD_EVENT_TYPES", "LEAD_STAGES", "ORIGIN_KINDS", "PEER_APPS"],
  "@/lib/db": ["db", "withoutQueryValues"],
  "@/lib/team": ["actorIsActive", "closeProposalsOf", "isUniqueViolation", "stillSignedIn"],
  // Keys for fingerprints; the rest is for tokens.ts alone (below).
  "@/lib/secrets": ["derivedKeys"],
  // The assistants members signed in: only whose token it is, never ending or making one.
  "@/lib/oauth-grants": ["authenticateGrant", "oauthPossible", "origin"],
  // Reads the texts of a form made here, for the consents a member confirms.
  "@/lib/form-words": ["formWords"],
  // Pure: how long a question's key gets.
  "@/lib/lead-form": ["KEY_LENGTH"],
  // Pure: how much of a form is looked for in texts.
  "@/lib/subject-bound": ["boundedSubjects", "otherSubject", "subjectSize"],
  "@/lib/jobs": ["queueOceanEvents"],
  "@/lib/media-files": ["readRange"],
  "@/lib/recordings": ["FINAL_ERRORS", "recordingFile", "recordingHash"],
  "@/lib/rate-limit": ["allow", "clientIp", "secondsLeft"],
  // Checks the addresses of the other apps (peer.ts).
  "@/lib/net-guard": ["resolvePublicHost"],
  "@/lib/report-period": ["DEFAULT_TEAM_TIME_ZONE", "localTime"],
  // Finished questions and answers, without who asked; never the way to ask one.
  "@/lib/campaign-chat/read": ["finishedQuestions"],
  "@/lib/campaign-chat/view": ["ANSWER_CUT"],
  // The plan as the Manager page shows it; never the way to apply or dismiss any of it.
  "@/lib/manager/view": ["planRows"],
  "@/lib/ad-accounts": ["accountDetail", "listAccounts"],
  "@/lib/ad-analysis": ["adAnalysis", "ANALYSIS_LEVELS", "parseAnalysisFilters", "ROW_LIMIT"],
  "@/lib/ad-changes": ["changeHistory"],
  // Pure: codes named in the API's description.
  "@/lib/ad-change-text": ["UNKNOWN_OUTCOMES"],
  // Pure: reads what a history row says, writes nothing.
  "@/lib/ad-edit-text": ["recordedChanges"],
  "@/lib/ad-scores": ["scoreRules", "winners"],
  "@/lib/ad-verdict": ["LANES"],
  "@/lib/alerts": ["openAlerts"],
  "@/lib/leads": ["addNote", "leadDetail", "leadsAfter", "logContact", "resolved", "setFollowUp", "updateLead"],
  "@/lib/stats": ["breakdown", "daysBetween", "LEVELS", "presetPeriod", "scopeFigures", "scopePeriod", "scopeToday", "statsScopes", "trend"],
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
