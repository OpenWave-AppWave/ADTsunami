import { createTranslator } from "next-intl";
import { describe, expect, it } from "vitest";
import pl from "../../messages/pl.json";
import { batchMail, batchSlack, LEAD_ALERT_KINDS, leadAlertMail, leadAlertSlack, type LeadFacts, type Render } from "./lead-messages";

const facts: LeadFacts = {
  id: "0b8f8a52-7b0c-4c3e-9d55-2f4c1b3a9e01",
  formName: "Formularz\r\nzimowy",
  campaignName: "Zimowa wyprzedaż",
  adName: "Zima <karuzela>",
  organic: false,
  createdTime: new Date("2026-12-16T10:00:00Z"),
  ownerName: "Jan Kowalski",
  followUpAt: new Date("2026-12-17T08:00:00Z"),
  meetingAt: new Date("2026-12-17T13:00:00Z"),
  fullName: "Anna Secret",
  email: "anna.secret@example.com",
  phone: "+48600999111",
};
const render = (includeContact: boolean): Render => ({
  t: createTranslator({ locale: "pl", messages: pl, namespace: "notifications.lead" }),
  when: (d) => d.toISOString(),
  baseUrl: "https://app.test",
  includeContact,
  slaMinutes: 15,
});
const PII = /Anna Secret|anna\.secret@example\.com|\+48600999111/;

describe("lead alerts", () => {
  it("carry no personal data by default, only the form, source, owner and a link", () => {
    for (const kind of LEAD_ALERT_KINDS) {
      const mail = leadAlertMail(kind, facts, render(false));
      const slack = leadAlertSlack(kind, facts, render(false));
      expect(JSON.stringify(mail)).not.toMatch(PII);
      expect(slack).not.toMatch(PII);
      expect(mail.subject).not.toMatch(/[\r\n]/);
      expect(mail.html.button?.url).toBe(`https://app.test/leads/${facts.id}`);
      expect(mail.text).toContain("Zimowa wyprzedaż");
      expect(mail.text).toContain("Jan Kowalski");
      expect(slack).toContain(`<https://app.test/leads/${facts.id}|Otwórz lead>`);
      expect(slack).toContain("Zima &lt;karuzela&gt;");
    }
    expect(leadAlertMail("lead_new", facts, render(false)).subject).toBe("Nowy lead: Formularz zimowy");
  });

  it("include contact details in the body (never the subject) when the team turned them on", () => {
    const mail = leadAlertMail("lead_new", facts, render(true));
    expect(mail.text).toContain("anna.secret@example.com");
    expect(mail.text).toContain("+48600999111");
    expect(mail.subject).not.toMatch(PII);
    expect(leadAlertSlack("lead_sla", facts, render(true))).toContain("Anna Secret");
  });

  it("summarise a batch with a plural count", () => {
    const mail = batchMail("lead_new", 23, render(false));
    expect(mail.subject).toBe("23 nowe leady");
    expect(mail.html.button?.url).toBe("https://app.test/leads?view=uncontacted");
  });

  it("summarise a burst of SLA alerts and of follow-ups with their own text", () => {
    const sla = batchMail("lead_sla", 25, render(false));
    expect(sla.subject).toBe("25 leadów czeka bez kontaktu");
    expect(sla.text).toContain("15 min");
    expect(sla.html.button?.url).toBe("https://app.test/leads?view=uncontacted");
    const followUp = batchMail("lead_follow_up", 22, render(false));
    expect(followUp.subject).toBe("22 leady czekają na zaplanowany kontakt");
    expect(followUp.html.button?.url).toBe("https://app.test/leads?view=today");
    expect(batchSlack("lead_sla", 25, render(false))).toContain("*25 leadów czeka bez kontaktu*");
  });

  it("remind of a meeting with its time, and summarise a burst into the upcoming meetings", () => {
    const mail = leadAlertMail("lead_meeting", facts, render(false));
    expect(mail.subject).toBe("Spotkanie 2026-12-17T13:00:00.000Z: Formularz zimowy");
    expect(mail.text).toContain("Spotkanie z leadem zaczyna się 2026-12-17T13:00:00.000Z.");
    const burst = batchMail("lead_meeting", 22, render(false));
    expect(burst.subject).toBe("22 spotkania wkrótce");
    expect(burst.html.button?.url).toBe("https://app.test/leads?view=meetings&when=upcoming");
  });
});
