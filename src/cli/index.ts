import { parseArgs } from "node:util";
import { z } from "zod";
import { scoreDueAccounts } from "@/lib/ad-scores";
import { runBackfills } from "@/lib/ad-backfill";
import { runAdsSync } from "@/lib/ads-sync";
import { evaluateAlerts } from "@/lib/alerts";
import { db } from "@/lib/db";
import { runAutopilot } from "@/lib/manager/autopilot";
import { dueAccounts, runPlan } from "@/lib/manager/plan";
import { sendDigestNow } from "@/lib/digest";
import { validateNewPassword } from "@/lib/passwords";
import { createMember, memberName } from "@/lib/team";

const USAGE =
  "usage: create-member --email <email> --name <name> [--password-stdin]\n       ads-sync\n       evaluate-alerts\n       manager-run [--account <id>]\n       send-digest --email <email> [--period daily|weekly]";

function promptHidden(label: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const stdin = process.stdin;
    if (!stdin.isTTY) return reject(new Error("no terminal for the password prompt; use --password-stdin"));
    process.stdout.write(label);
    let value = "";
    const finish = (error?: Error) => {
      stdin.setRawMode(false);
      stdin.pause();
      stdin.off("data", onData);
      process.stdout.write("\n");
      if (error) reject(error);
      else resolve(value);
    };
    const onData = (chunk: string) => {
      for (const char of chunk) {
        if (char === "\r" || char === "\n") return finish();
        if (char === "\u0003") return finish(new Error("cancelled"));
        value = char === "\u007f" || char === "\b" ? value.slice(0, -1) : value + char;
      }
    };
    stdin.setRawMode(true);
    stdin.setEncoding("utf8");
    stdin.resume();
    stdin.on("data", onData);
  });
}

async function readPasswordFromStdin() {
  let input = "";
  for await (const chunk of process.stdin) input += chunk;
  return input.split(/\r?\n/)[0];
}

async function main(): Promise<number> {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: { email: { type: "string" }, name: { type: "string" }, "password-stdin": { type: "boolean" }, period: { type: "string" }, account: { type: "string" } },
  });
  if (positionals[0] === "evaluate-alerts") {
    console.log(JSON.stringify(await evaluateAlerts()));
    return 0;
  }
  if (positionals[0] === "manager-run") {
    // The worker's scheduled run now (without the AI's texts), then autopilot: one account or every one with a target.
    if (!process.env.ENCRYPTION_KEYS) {
      console.error("ENCRYPTION_KEYS is not set");
      return 1;
    }
    const ids = values.account ? [values.account] : await dueAccounts("daily");
    for (const id of ids) {
      const run = await runPlan(id, { ai: false, memberId: null });
      console.log(JSON.stringify({ account: id, run, autopilot: run.ok ? await runAutopilot(id) : null }));
    }
    return 0;
  }
  if (positionals[0] === "send-digest") {
    const email = z.email().max(254).safeParse(values.email?.trim());
    const period = z.enum(["daily", "weekly"]).safeParse(values.period ?? "weekly");
    if (!email.success || !period.success) {
      console.error(USAGE);
      return 1;
    }
    const result = await sendDigestNow(email.data, period.data);
    console.log(result);
    return result === "sent" || result === "already_sent" ? 0 : 2;
  }
  if (positionals[0] === "ads-sync") {
    if (!process.env.ENCRYPTION_KEYS) {
      console.error("ENCRYPTION_KEYS is not set");
      return 1;
    }
    const synced = await runAdsSync();
    console.log(JSON.stringify({ ...synced, scored: await scoreDueAccounts(), backfilled: await runBackfills() }));
    return 0;
  }
  if (positionals[0] !== "create-member") {
    console.error(USAGE);
    return 1;
  }
  const email = z.email().max(254).safeParse(values.email?.trim());
  const name = memberName.safeParse(values.name);
  if (!email.success || !name.success) {
    console.error(`invalid ${email.success ? "name" : "email"}\n${USAGE}`);
    return 1;
  }

  let password: string;
  if (values["password-stdin"]) {
    password = await readPasswordFromStdin();
  } else {
    password = await promptHidden("Password: ");
    if ((await promptHidden("Repeat password: ")) !== password) {
      console.error("passwords do not match");
      return 1;
    }
  }
  const passwordError = await validateNewPassword(password);
  if (passwordError) {
    console.error(passwordError.replaceAll("_", " "));
    return 1;
  }

  const result = await createMember(email.data, name.data, password);
  if (!result.ok) {
    console.error("a member with this email already exists");
    return 2;
  }
  console.log(`member created: ${email.data.toLowerCase()}`);
  return 0;
}

try {
  process.exitCode = await main();
} catch (error) {
  // Drizzle query errors embed the query parameters (password hashes); print only the database's own message.
  const cause = error instanceof Error && error.cause instanceof Error ? error.cause : error;
  console.error(cause instanceof Error ? cause.message : "unexpected error");
  process.exitCode = 1;
} finally {
  await db.$client.end();
}
