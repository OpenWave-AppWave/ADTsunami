import { afterEach, expect, it, vi } from "vitest";
import { notificationsRound } from "@/worker/notifications";

const ran = vi.hoisted(() => [] as string[]);
const failing = vi.hoisted(() => ({ step: "" }));
const step = vi.hoisted(() => (name: string, value: unknown) => async () => {
  ran.push(name);
  if (failing.step === name) throw new Error(`anna@klient.example in ${name}`);
  return value;
});
vi.mock("@/lib/lead-alerts", () => ({ queueLeadReminders: step("reminders", { followUps: 0, sla: 0, meetings: 0 }) }));
vi.mock("@/lib/notifications", () => ({ sendPendingNotifications: step("sending", 0), pruneOld: step("clean-up", undefined) }));
vi.mock("@/lib/digest", () => ({ sendDueDigests: step("digests", 0) }));

afterEach(() => void (ran.length = 0));

it("sends the alerts and digests also when a step before them fails, which the log names", async () => {
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  for (const name of ["reminders", "sending", "digests", "clean-up"]) {
    failing.step = name;
    await notificationsRound(new AbortController().signal);
    expect(ran.splice(0)).toEqual(["reminders", "sending", "digests", "clean-up"]);
    const [[line], ...more] = log.mock.calls.splice(0);
    expect(line).toMatch(new RegExp(`^notifications: ${name} failed: Error\\n {4}at .*notifications\\.test\\.ts:\\d+`));
    expect([more, String(line).includes("anna")]).toEqual([[], false]);
  }
});

it("stops between the steps when the worker does", async () => {
  await expect(notificationsRound(AbortSignal.abort(new Error("stopped")))).rejects.toThrow("stopped");
  expect(ran).toEqual([]);
});
