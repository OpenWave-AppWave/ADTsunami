import { sendDueDigests } from "@/lib/digest";
import { eachAlone } from "@/lib/each-alone";
import { queueLeadReminders } from "@/lib/lead-alerts";
import { pruneOld, sendPendingNotifications } from "@/lib/notifications";

/** What the `notifications` queue does every minute; a step that fails is logged and holds up none after it. */
const STEPS: { name: string; run: () => Promise<unknown> }[] = [
  {
    name: "reminders",
    run: async () => {
      const due = await queueLeadReminders();
      if (due.followUps || due.sla) console.log(`notifications: ${due.followUps} follow-up reminders, ${due.sla} SLA alerts queued`);
    },
  },
  {
    name: "sending",
    run: async () => {
      const sent = await sendPendingNotifications();
      if (sent) console.log(`notifications: ${sent} sent`);
    },
  },
  {
    name: "digests",
    run: async () => {
      const digests = await sendDueDigests();
      if (digests) console.log(`notifications: ${digests} digests sent`);
    },
  },
  { name: "clean-up", run: () => pruneOld() },
];

export async function notificationsRound(signal: AbortSignal) {
  for (const { name, run } of STEPS) await eachAlone(`notifications: ${name}`, [run], (step) => step(), signal);
}
