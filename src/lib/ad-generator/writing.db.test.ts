import { randomBytes, randomUUID } from "node:crypto";
import { eq, inArray, sql } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { adBrief, adImage, adWriting, appSetting, generationCost } from "@/db/schema";
import type { AiJsonInput, aiJson } from "@/lib/ai-text";
import { db } from "@/lib/db";
import type { textInference } from "@/lib/runware";
import { createMember, deactivateMember, reactivateMember } from "@/lib/team";
import { signedIn } from "@/test/signed-in";
import { writeNow } from "@/test/written";
import { chooseText, keepText } from "./flow";
import type { CopyPackage } from "./schema";
import { type BriefInput, deleteBrief, getBrief, keepFlow, saveBrief, saveRunwareKey, setRunwareBudget } from "./service";
import type { Offer } from "./steps";
import { cancelTexts, runWriting, startWriting, waitingRuns, writingOf, writingStates } from "./writing";

// Feature 029: runs of the AI (`ad_writing`). The provider is a stub that writes as far as a test lets it.
const OFFER = "Montujemy automatyczne nawadnianie ogrodów";
let memberId: string;

const pkg = (): CopyPackage => ({
  analysis: null,
  hooks: Array.from({ length: 8 }, (_, i) => ({ type: "label" as const, text: `Hook ${i}`, bucket: "new" as const })),
  ads: [1, 2, 3].map((n) => ({ angle: "a", hook: `Tekst ${n}`, primaryText: `Tekst ${n}: zielony trawnik bez pracy.`, headline: `Nagłówek ${n}`, description: "Wycena", cta: "get_quote" as const, image: { concept: `Ogród ${n} o zachodzie`, onImageText: "", style: "" }, compliance: [] })),
  form: { type: "more_volume", reason: "r", intro: { headline: "Wycena", text: "Pytania." }, prefill: ["email"], questions: [], privacyNote: "", thankYou: { headline: "Dziękujemy", text: "Oddzwonimy.", cta: "Strona" } },
});
const WHOLE = JSON.stringify(pkg());
/** The answer up to the middle of the n-th headline: the texts before it are finished. */
const upTo = (n: number) => WHOLE.slice(0, WHOLE.indexOf(`Nagłówek ${n}`) + 5);
const words = (n: number, headline = `Nagłówek ${n}`) => ({ primaryText: `Tekst ${n}: zielony trawnik bez pracy.`, headline, description: "Wycena", cta: "get_quote" as const });

const offer = (change: Partial<Offer["brief"]> = {}): BriefInput => ({ name: "", brief: { offer: OFFER, ...change }, accountId: null, referenceAdId: null, referenceCopy: "", dropUpload: false });
async function newAd(change: Partial<Offer["brief"]> = {}) {
  const made = await saveBrief(null, offer(change), memberId);
  if (!made.ok) throw new Error(made.error);
  return made.id;
}
const seen = async (id: string) => {
  const writing = await writingOf(id);
  if (!writing) throw new Error("gone");
  return writing;
};
const texts = async (id: string) => (await seen(id)).texts!;
const queued: string[] = [];
const queue = async (id: string) => void queued.push(id);
async function start(id: string, options: Parameters<typeof startWriting>[4] = {}, kind: "texts" | "details" = "texts") {
  const started = await startWriting(id, kind, memberId, async () => true, options, queue);
  if (!started.ok || !started.id) throw new Error("not started");
  return started.id;
}

/** Runware as far as a test lets it write: `write` shows an answer, `end` finishes the call. */
function provider() {
  const gate = Promise.withResolvers<Awaited<ReturnType<typeof textInference>>>();
  const begun = Promise.withResolvers<(answer: string) => void>();
  const calls: { user: string; signal?: AbortSignal }[] = [];
  const text: typeof textInference = (_key, { user }, { onText, signal } = {}) => {
    calls.push({ user, signal });
    // Like a cut connection: what it cost, nobody says.
    signal?.addEventListener("abort", () => gate.resolve({ ok: false, error: { code: "runware_unavailable", retryable: true } }));
    begun.resolve(onText ?? (() => {}));
    return gate.promise;
  };
  return { text, calls, write: async (answer: string) => (await begun.promise)(answer), end: gate.resolve };
}
const whole = { ok: true as const, value: { text: WHOLE, cost: 0.031 } };
const spent = async (run: string) => (await db.select({ cost: generationCost.cost }).from(generationCost).where(eq(generationCost.taskUuid, run))).map((r) => Number(r.cost));

/** The team's text AI for details, writing `answer` piece by piece as it is told to. */
function detailsAi(answer: Record<string, string>) {
  const said = Promise.withResolvers<void>();
  const begun = Promise.withResolvers<void>();
  const sent: string[] = [];
  let show: (text: string) => void = () => {};
  const ask = async <T,>({ user, schema, onText }: AiJsonInput<T>) => {
    sent.push(user);
    show = onText ?? show;
    begun.resolve();
    await said.promise;
    return { ok: true as const, data: schema.parse(answer), provider: "openrouter" as const, model: "x", costUsd: 0.004 };
  };
  return { ask: ask as typeof aiJson, sent, end: said.resolve, write: async (text: string) => (await begun.promise, show(text)) };
}

beforeEach(async () => {
  await db.execute(sql`delete from ad_image; delete from ad_brief; delete from generation_cost`);
  await db.delete(appSetting).where(inArray(appSetting.name, ["runware", "openrouter", "ai_text"]));
  queued.length = 0;
  // A member of its own per test: the hourly limits count per member.
  const member = await createMember(`writing.${randomBytes(4).toString("hex")}@db-test.example`, "Writing Tester", "db-test-password-1234");
  if (!member.ok) throw new Error("member");
  memberId = member.userId;
  expect(await saveRunwareKey("runware-test-key-0001", 20, await signedIn(memberId), async () => ({ ok: true, value: null }))).toEqual({ ok: true });
});
afterAll(async () => {
  // Files share the run's database, in an order that changes: other tests count these rows.
  await db.delete(appSetting).where(inArray(appSetting.name, ["runware", "openrouter", "ai_text"]));
  await db.$client.end();
});

describe("a run of texts", () => {
  it("goes on once however often it is asked for, and a repeated job neither writes nor pays again", async () => {
    const id = await newAd();
    const both = await Promise.all([start(id), start(id)]);
    expect(both[0]).toBe(both[1]);
    expect(queued).toEqual([both[0]]);
    // The database itself refuses a second one.
    await expect(db.insert(adWriting).values({ briefId: id, kind: "texts" })).rejects.toThrow();
    const ai = provider();
    ai.end(whole);
    const outcomes = await Promise.all([runWriting(both[0], { text: ai.text }), runWriting(both[0], { text: ai.text })]);
    expect(outcomes.sort()).toEqual(["done", "skipped"]);
    expect(await runWriting(both[0], { text: ai.text })).toBe("skipped");
    expect(ai.calls).toHaveLength(1);
    expect(await spent(both[0])).toEqual([0.031]);
    expect(await texts(id)).toMatchObject({ state: "done", settled: true, costUsd: 0.031 });
    expect((await getBrief(id))?.versions).toHaveLength(1);
  });

  it("shows each text as it is written, and takes what a member picked and corrected into the whole set", async () => {
    const id = await newAd();
    const run = await start(id);
    expect(await texts(id)).toMatchObject({ state: "waiting", ads: [] });
    expect((await writingStates()).get(id)).toBe("writing");
    const ai = provider();
    const working = runWriting(run, { text: ai.text, saveMs: 5 });
    await ai.write(upTo(2));
    await vi.waitFor(async () => expect((await texts(id)).ads).toHaveLength(2));
    const { ads } = await texts(id);
    expect(ads[0].ad?.headline).toBe("Nagłówek 1");
    expect(ads[1]).toEqual({ text: { primaryText: "Tekst 2: zielony trawnik bez pracy.", headline: "Nagłó", description: "", cta: null }, ad: null });
    // No version yet; what is unfinished can be neither picked nor gone on with.
    expect((await getBrief(id))?.versions).toEqual([]);
    expect(await keepText(id, memberId, { versionId: null, run, adIndex: 1, text: words(2) })).toEqual({ ok: false, error: "invalid" });
    expect(await chooseText(id, memberId, { versionId: null, run, adIndex: 0, text: words(1) })).toEqual({ ok: false, error: "invalid" });
    const mine = words(1, "Mój nagłówek");
    expect(await keepText(id, memberId, { versionId: null, run, adIndex: 0, text: mine, knownText: null })).toEqual({ ok: true, pick: null });
    // Another tab that has not seen it does not write over it.
    expect(await keepText(id, memberId, { versionId: null, run, adIndex: 0, text: words(1, "Inny"), knownText: null })).toEqual({ ok: false, error: "changed_elsewhere" });
    expect(await keepText(id, memberId, { versionId: null, run, adIndex: 0, text: mine, knownText: null })).toMatchObject({ ok: true });
    ai.end(whole);
    expect(await working).toBe("done");
    const { versions, flow } = (await getBrief(id))!;
    expect(versions.map((v) => [v.n, v.edited, v.cost, v.pkg.ads[0].headline])).toEqual([[2, true, 0, "Mój nagłówek"], [1, false, 0.031, "Nagłówek 1"]]);
    expect(flow).toMatchObject({ pick: { versionId: versions[0].id, adIndex: 0 }, draft: null });
    expect((await writingStates()).get(id)).toBe("ready");
    // Typed in the moment the set became whole: on top of it, not lost.
    expect(await keepText(id, memberId, { versionId: null, run, adIndex: 0, text: words(1, "Mój lepszy nagłówek"), knownText: mine })).toMatchObject({ ok: true });
    expect((await getBrief(id))?.versions[0].pkg.ads[0].headline).toBe("Mój lepszy nagłówek");
  });

  it("stopped by a member keeps the finished texts, counts the estimate, and goes on with one of them", async () => {
    const id = await newAd();
    const run = await start(id);
    const ai = provider();
    const working = runWriting(run, { text: ai.text, saveMs: 5 });
    await ai.write(upTo(3));
    await vi.waitFor(async () => expect((await texts(id)).ads).toHaveLength(3));
    expect(await cancelTexts(id)).toEqual({ ok: true });
    expect(await working).toBe("cancelled");
    expect(ai.calls[0].signal?.aborted).toBe(true);
    expect(await texts(id)).toMatchObject({ state: "cancelled", settled: true, costUsd: 0.1, versionId: null });
    expect((await getBrief(id))?.versions).toEqual([]);
    expect(await chooseText(id, memberId, { versionId: null, run, adIndex: 2, text: words(3) })).toEqual({ ok: false, error: "invalid" });
    expect(await chooseText(id, memberId, { versionId: null, run, adIndex: 1, text: words(2, "Mój") })).toMatchObject({ ok: true, pick: { adIndex: 1 } });
    const [version] = (await getBrief(id))!.versions;
    expect(version.pkg.ads.map((ad) => [ad.headline, ad.image.concept])).toEqual([["Nagłówek 1", "Ogród 1 o zachodzie"], ["Mój", "Ogród 2 o zachodzie"]]);
    expect(version.pkg.form).not.toBeNull();
    expect((await texts(id)).versionId).toBe(version.id);
  });

  it("cancelled before anybody began costs nothing and is never written", async () => {
    const id = await newAd();
    const run = await start(id);
    await cancelTexts(id);
    expect(await texts(id)).toMatchObject({ state: "cancelled", settled: true, costUsd: 0 });
    const ai = provider();
    expect(await runWriting(run, { text: ai.text })).toBe("skipped");
    expect(ai.calls).toEqual([]);
  });

  it.each(["texts", "details"] as const)("of %s that waits is not begun once its member's access was ended, costs nothing and says why", async (kind) => {
    const id = await newAd();
    const run = await start(id, {}, kind);
    const colleague = await createMember(`writing.${randomBytes(4).toString("hex")}@db-test.example`, "Colleague", "db-test-password-1234");
    if (!colleague.ok) throw new Error("member");
    expect(await deactivateMember(colleague.userId, memberId)).toEqual({ ok: true });
    // Back since: what they asked for before stays ended.
    expect(await reactivateMember(colleague.userId, memberId)).toMatchObject({ ok: true });
    const ai = provider();
    ai.end(whole);
    const ask = vi.fn();
    expect(await runWriting(run, { text: ai.text, ask: ask as never })).toBe("failed");
    expect([ai.calls.length, ask.mock.calls.length, await spent(run)]).toEqual([0, 0, []]);
    expect((await seen(id))[kind]).toMatchObject({ state: "failed", error: "access_ended", settled: true, costUsd: 0 });
    // Whoever is signed in now asks anew.
    expect(await start(id, {}, kind)).not.toBe(run);
    expect(await startWriting(await newAd(), kind, memberId, async () => false, {}, queue)).toEqual({ ok: false, error: "unauthorized" });
  });

  it("whose worker died ends by itself, with its reservation counted, and cannot finish later", async () => {
    const id = await newAd();
    const run = await start(id);
    const ai = provider();
    const working = runWriting(run, { text: ai.text, saveMs: 60_000 });
    await ai.write(upTo(2));
    await db.update(adWriting).set({ beatAt: new Date(Date.now() - 31_000) }).where(eq(adWriting.id, run));
    expect(await texts(id)).toMatchObject({ state: "failed", error: "writing_interrupted", settled: true, costUsd: 0.2 });
    ai.end(whole);
    expect(await working).toBe("failed");
    expect((await getBrief(id))?.versions).toEqual([]);
    // A retry is another run, paid for itself.
    expect(await start(id)).not.toBe(run);
  });

  it("interrupted or repeated never pays the model a second time", async () => {
    const id = await newAd();
    const run = await start(id);
    const first = provider();
    const dead = runWriting(run, { text: first.text, saveMs: 60_000 });
    await first.write(upTo(2));
    // The queue hands the job out again while it runs, and again after its worker died.
    const again = provider();
    again.end(whole);
    expect(await runWriting(run, { text: again.text })).toBe("skipped");
    await db.update(adWriting).set({ beatAt: new Date(Date.now() - 31_000) }).where(eq(adWriting.id, run));
    expect(await waitingRuns()).toEqual([]);
    expect(await runWriting(run, { text: again.text })).toBe("skipped");
    expect(again.calls).toEqual([]);
    expect(await spent(run)).toEqual([0.2]);
    // Even a run set back by hand cannot reserve money twice: the ledger holds one row per run.
    await db.update(adWriting).set({ state: "waiting", error: null, finishedAt: null }).where(eq(adWriting.id, run));
    await expect(runWriting(run, { text: again.text })).rejects.toThrow();
    expect(again.calls).toEqual([]);
    expect(await spent(run)).toEqual([0.2]);
    first.end(whole);
    await dead;
  });

  it("keeps to the month's budget in the worker, also side by side, and to each member's hourly limit", async () => {
    await setRunwareBudget(0.22, memberId);
    const ids = [await newAd(), await newAd()];
    const ai = provider();
    const runs = await Promise.all(ids.map((id) => start(id)));
    // Each reserves 0.20 USD before it asks: only one of the two fits, also after the other cost 0.031.
    const working = runs.map((run) => runWriting(run, { text: ai.text }));
    await ai.write(upTo(1));
    ai.end(whole);
    expect((await Promise.all(working)).sort()).toEqual(["done", "failed"]);
    expect(ai.calls).toHaveLength(1);
    expect((await Promise.all(ids.map(texts))).map((run) => run.error).sort()).toEqual(["budget_reached", null]);

    // 30 sets an hour per member; the two above count.
    const id = await newAd();
    for (let n = 0; n < 28; n++) {
      await start(id);
      await cancelTexts(id);
    }
    expect(await startWriting(id, "texts", memberId, async () => true, {}, queue)).toEqual({ ok: false, error: "rate_limited" });
    const filled = async () => {
      const started = await startWriting(id, "details", memberId, async () => true, {}, queue);
      if (started.ok) await db.update(adWriting).set({ state: "done", finishedAt: new Date() }).where(eq(adWriting.id, started.id ?? ""));
      return started.ok;
    };
    for (let n = 0; n < 30; n++) expect(await filled()).toBe(true);
    expect(await filled()).toBe(false);
  });

  it("that no worker took is sent again, then ends", async () => {
    const id = await newAd();
    const run = await start(id);
    expect(await waitingRuns()).toEqual([]);
    const since = (ms: number) => db.update(adWriting).set({ createdAt: new Date(Date.now() - ms) }).where(eq(adWriting.id, run));
    await since(20_000);
    expect(await waitingRuns()).toEqual([run]);
    await since(6 * 60_000);
    expect(await waitingRuns()).toEqual([]);
    expect(await texts(id)).toMatchObject({ state: "failed", error: "writing_not_started", costUsd: 0 });
  });

  it("stops with the worker as interrupted", async () => {
    const id = await newAd();
    const ai = provider();
    const stop = new AbortController();
    const working = runWriting(await start(id), { text: ai.text, saveMs: 5, stop: stop.signal });
    await ai.write(upTo(1));
    stop.abort();
    expect(await working).toBe("failed");
    expect(await texts(id)).toMatchObject({ error: "writing_interrupted", settled: true });
  });

  it("lets the provider go when its ad is deleted, and what it cost stays counted", async () => {
    const id = await newAd();
    const run = await start(id);
    const ai = provider();
    const working = runWriting(run, { text: ai.text, saveMs: 5 });
    await ai.write(upTo(1));
    await deleteBrief(id);
    expect(await working).toBe("cancelled");
    expect(ai.calls[0].signal?.aborted).toBe(true);
    expect(await spent(run)).toEqual([0.1]);
    expect(await writingOf(id)).toBeNull();
  });

  it("says why the provider did not write, and counts nothing for a refusal", async () => {
    const id = await newAd();
    expect(await writeNow(id, memberId, { text: async () => ({ ok: false, error: { code: "runware_balance", retryable: false, free: true } }) })).toEqual({ ok: false, error: "runware_balance" });
    expect(await texts(id)).toMatchObject({ costUsd: 0, settled: true });
    expect(await writeNow(id, memberId, { text: async () => ({ ok: false, error: { code: "runware_timeout", retryable: true } }) })).toEqual({ ok: false, error: "runware_timeout" });
    expect(await texts(id)).toMatchObject({ costUsd: 0.1 });
    await setRunwareBudget(0.15, memberId);
    expect(await writeNow(id, memberId, { text: provider().text })).toEqual({ ok: false, error: "budget_reached" });
    expect(await texts(id)).toMatchObject({ costUsd: 0 });
    await expect(runWriting(await start(id), { text: async () => { throw new Error("boom"); } })).resolves.toBe("failed");
  });

  it("counts what a provider reported for an answer that failed, else the estimate once some text was there", async () => {
    const id = await newAd();
    expect(await writeNow(id, memberId, { text: async () => ({ ok: false, error: { code: "runware_unavailable", retryable: true, cost: 0.042 } }) })).toEqual({ ok: false, error: "runware_unavailable" });
    expect(await texts(id)).toMatchObject({ costUsd: 0.042 });
  });

  /** A run whose first two texts are finished and which still writes. */
  async function halfWritten(id: string) {
    const run = await start(id);
    const ai = provider();
    const working = runWriting(run, { text: ai.text, saveMs: 5 });
    await ai.write(upTo(3));
    await vi.waitFor(async () => expect((await texts(id)).ads[1]?.ad).toBeTruthy());
    return { run, ai, working };
  }
  const picked = async (id: string) => {
    const { versions, flow } = (await getBrief(id))!;
    return versions.find((v) => v.id === flow.pick?.versionId)?.pkg.ads[flow.pick?.adIndex ?? 0];
  };

  it("asks before late words replace what another member made of the text once the set was whole", async () => {
    const id = await newAd();
    const { run, ai, working } = await halfWritten(id);
    ai.end(whole);
    await working;
    const { versions } = (await getBrief(id))!;
    expect(await keepText(id, memberId, { versionId: versions[0].id, adIndex: 0, text: words(1, "Od Jana"), knownPick: null })).toMatchObject({ ok: true });
    const late = { versionId: null, run, adIndex: 0, text: words(1, "Od Anny") };
    expect(await keepText(id, memberId, { ...late, knownText: null })).toEqual({ ok: false, error: "changed_elsewhere" });
    expect((await picked(id))?.headline).toBe("Od Jana");
    // The member said so.
    expect(await keepText(id, memberId, late)).toMatchObject({ ok: true });
    expect((await picked(id))?.headline).toBe("Od Anny");
  });

  it("takes a correction with one empty field into the set without the rest of it being lost", async () => {
    const id = await newAd();
    const { run, ai, working } = await halfWritten(id);
    const half = { ...words(1, ""), primaryText: "Moje własne zdanie o ogrodzie." };
    await keepText(id, memberId, { versionId: null, run, adIndex: 0, text: half, knownText: null });
    ai.end(whole);
    await working;
    expect(await picked(id)).toMatchObject({ primaryText: "Moje własne zdanie o ogrodzie.", headline: "Nagłówek 1" });
    // The headline typed a moment later is no conflict with the one that filled the gap.
    expect(await keepText(id, memberId, { versionId: null, run, adIndex: 0, text: { ...half, headline: "Mój" }, knownText: half })).toMatchObject({ ok: true });
    expect((await picked(id))?.headline).toBe("Mój");
  });

  it("stopped half way keeps such a correction of the texts beside the picked one too", async () => {
    const id = await newAd();
    const { run, working } = await halfWritten(id);
    await keepText(id, memberId, { versionId: null, run, adIndex: 0, text: { ...words(1, ""), primaryText: "Moje własne zdanie." }, knownText: null });
    await cancelTexts(id);
    await working;
    await chooseText(id, memberId, { versionId: null, run, adIndex: 1, text: words(2) });
    expect((await getBrief(id))?.versions[0].pkg.ads[0]).toMatchObject({ primaryText: "Moje własne zdanie.", headline: "Nagłówek 1" });
  });

  it("keeps a corrected text with its own notes and picture when the AI had to answer again", async () => {
    const id = await newAd();
    const first = pkg();
    first.ads[1].compliance = [{ issue: "Uwaga do pierwszej odpowiedzi", severity: "warning", fix: "f" }];
    const cut = JSON.stringify(first);
    const second = pkg();
    second.ads = second.ads.map((ad, i) => ({ ...ad, primaryText: `Zupełnie inny tekst numer ${i}.`, image: { ...ad.image, concept: "Coś zupełnie innego" } }));
    const answers = [{ text: cut.slice(0, -40), cost: 0.01 }, { text: JSON.stringify(second), cost: 0.01 }];
    const run = await start(id);
    const shown = Promise.withResolvers<void>();
    const text: typeof textInference = async (_key, _input, { onText } = {}) => {
      onText?.(answers[0].text);
      await shown.promise;
      return { ok: true, value: answers.shift()! };
    };
    const working = runWriting(run, { text, saveMs: 5 });
    await vi.waitFor(async () => expect((await texts(id)).ads[1]?.ad).toBeTruthy());
    await keepText(id, memberId, { versionId: null, run, adIndex: 1, text: words(2, "Mój"), knownText: null });
    shown.resolve();
    expect(await working).toBe("done");
    expect(await picked(id)).toMatchObject({ headline: "Mój", primaryText: words(2).primaryText, image: { concept: "Ogród 2 o zachodzie" }, compliance: [{ issue: "Uwaga do pierwszej odpowiedzi" }] });
    // The ones nobody touched are the second answer's.
    expect((await getBrief(id))?.versions[0].pkg.ads[0].primaryText).toBe("Zupełnie inny tekst numer 0.");
  });

  it("leaves a pick made among the former texts meanwhile, with its picture", async () => {
    const id = await newAd();
    const before = provider();
    before.end(whole);
    const written = await writeNow(id, memberId, { text: before.text });
    if (!written.ok) throw new Error(written.error);
    const { ai, working } = await halfWritten(id);
    const kept = await chooseText(id, memberId, { versionId: written.versionId, adIndex: 2, text: words(3), knownPick: null });
    ai.end(whole);
    await working;
    expect((await getBrief(id))?.flow.pick).toEqual(kept.ok && kept.pick);
    // A pick from before they were asked for is made again.
    const next = provider();
    next.end(whole);
    await writeNow(id, memberId, { text: next.text });
    expect((await getBrief(id))?.flow.pick).toBeNull();
  });

  describe("beside a member's own text", () => {
    const own = { primaryText: "Moje słowa o ogrodzie.", headline: "Moje", description: "", cta: "learn_more" as const };
    const ownIn = async (id: string) => (await getBrief(id))?.versions[0].pkg.ads.filter((ad) => ad.own);

    it("never start by themselves, and leave it a choice while and after they are written", async () => {
      const id = await newAd();
      await keepText(id, memberId, { versionId: null, adIndex: null, text: own, knownText: null });
      expect(await startWriting(id, "texts", memberId, async () => true, { first: true }, queue)).toEqual({ ok: true, id: null });
      const { ai, working } = await halfWritten(id);
      expect((await seen(id)).own).toEqual(own);
      ai.end(whole);
      await working;
      expect((await seen(id)).own).toEqual(own);
      const { versions } = (await getBrief(id))!;
      // One of the AI's, then the own one after all: both sets of words are there.
      const first = await chooseText(id, memberId, { versionId: versions[0].id, adIndex: 0, text: words(1), knownPick: null });
      if (!first.ok) throw new Error(first.error);
      expect((await seen(id)).own).toEqual(own);
      const second = await chooseText(id, memberId, { versionId: first.pick.versionId, adIndex: null, text: own, knownPick: first.pick, knownText: own });
      expect(second).toMatchObject({ ok: true, pick: { adIndex: 3 } });
      expect(await picked(id)).toMatchObject({ ...own, own: true });
      expect((await getBrief(id))?.versions[0].pkg.ads).toHaveLength(4);
      expect((await seen(id)).own).toBeNull();
      // Corrected there it is still the same one.
      if (second.ok) await keepText(id, memberId, { versionId: second.pick.versionId, adIndex: null, text: { ...own, headline: "Moje lepsze" }, knownPick: second.pick, knownText: own });
      expect(await ownIn(id)).toMatchObject([{ headline: "Moje lepsze" }]);
      // And it goes on beside the next ones.
      const next = provider();
      next.end(whole);
      await writeNow(id, memberId, { text: next.text });
      expect((await seen(id)).own?.headline).toBe("Moje lepsze");
    });

    it("go into the set with it when it was picked while they were written, and into what a stopped run left", async () => {
      const id = await newAd();
      await keepText(id, memberId, { versionId: null, adIndex: null, text: own, knownText: null });
      const { run, ai, working } = await halfWritten(id);
      await keepText(id, memberId, { versionId: null, run, adIndex: 0, text: words(1, "Poprawiony"), knownText: null });
      await keepText(id, memberId, { versionId: null, run, adIndex: null, text: own, knownText: own });
      ai.end(whole);
      await working;
      expect(await picked(id)).toMatchObject({ ...own, own: true });
      expect((await getBrief(id))?.versions[0].pkg.ads[0].headline).toBe("Poprawiony");

      const other = await newAd();
      await keepText(other, memberId, { versionId: null, adIndex: null, text: own, knownText: null });
      const half = await halfWritten(other);
      await cancelTexts(other);
      await half.working;
      expect(await chooseText(other, memberId, { versionId: null, run: half.run, adIndex: 1, text: words(2), knownText: null })).toMatchObject({ ok: true, pick: { adIndex: 1 } });
      expect(await ownIn(other)).toMatchObject([own]);
    });

    it("ask before one member's own text replaces another's", async () => {
      const id = await newAd();
      await keepText(id, memberId, { versionId: null, adIndex: null, text: own, knownText: null });
      const mine = { versionId: null, adIndex: null, text: { ...own, headline: "Inne" }, knownText: null };
      expect(await keepText(id, memberId, mine)).toEqual({ ok: false, error: "changed_elsewhere" });
      expect(await chooseText(id, memberId, mine)).toEqual({ ok: false, error: "changed_elsewhere" });
    });

    it("written alone it is for whatever the offer says", async () => {
      const id = await newAd();
      await chooseText(id, memberId, { versionId: null, adIndex: null, text: own });
      const changed = await saveBrief(id, offer({ offer: "Budujemy baseny" }), memberId);
      expect(changed.ok && changed.kept.stale).toBe(false);
    });
  });

  it("starts by itself only for an ad nobody asked for yet", async () => {
    const id = await newAd();
    const run = await start(id, { first: true });
    await cancelTexts(id);
    expect(await startWriting(id, "texts", memberId, async () => true, { first: true }, queue)).toEqual({ ok: true, id: run });
    const own = await newAd();
    await chooseText(own, memberId, { versionId: null, adIndex: null, text: words(1) });
    expect(await startWriting(own, "texts", memberId, async () => true, { first: true }, queue)).toEqual({ ok: true, id: null });
    expect(queued).toEqual([run]);
  });

  it("is for the earlier offer once that changes: said, replaced only on request, and right again with the old words", async () => {
    const id = await newAd();
    const run = await start(id);
    const ai = provider();
    const working = runWriting(run, { text: ai.text, saveMs: 5 });
    await ai.write(upTo(2));
    expect(await texts(id)).toMatchObject({ stale: false });
    await saveBrief(id, offer({ offer: "Budujemy baseny" }), memberId);
    expect(await texts(id)).toMatchObject({ state: "writing", stale: true });
    const next = await start(id);
    expect(next).not.toBe(run);
    expect(await start(id)).toBe(next);
    expect(await working).toBe("cancelled");
    const second = provider();
    second.end(whole);
    await runWriting(next, { text: second.text });
    expect(second.calls[0].user).toContain("Budujemy baseny");
    expect((await seen(id)).kept.stale).toBe(false);
    expect(await saveBrief(id, offer({ offer: OFFER }), memberId)).toMatchObject({ kept: { stale: true } });
    expect(await saveBrief(id, offer({ offer: "Budujemy baseny" }), memberId)).toMatchObject({ kept: { stale: false } });
    // Another account asks for no other texts, also when the page says what it knew before.
    const { offer: known } = (await seen(id)).kept;
    expect(await saveBrief(id, { ...known, accountId: "2001", dropUpload: false }, memberId, known)).toMatchObject({ changed: false, kept: { stale: false } });
  });
});

describe("an offer's details", () => {
  const HALF = '{"offerName":"Ogród bez pracy","avatar":"Właściciele domów","proof":"","dreamOutcome":"Zielony tra';
  const ANSWER = { offerName: "Ogród bez pracy", avatar: "Właściciele domów", proof: "", dreamOutcome: "Zielony trawnik", ctaGoal: "Umówić wycenę" };

  it("fill in one after another, and leave a field alone that a member typed into meanwhile", async () => {
    const id = await newAd();
    const run = await start(id, {}, "details");
    const ai = detailsAi(ANSWER);
    const working = runWriting(run, { ask: ai.ask, saveMs: 5 });
    await ai.write(HALF);
    await vi.waitFor(async () => expect((await seen(id)).details?.now).toEqual({ key: "dreamOutcome", text: "Zielony tra" }));
    const { kept } = await seen(id);
    expect(kept.offer).toMatchObject({ name: "Ogród bez pracy", brief: { offerName: "Ogród bez pracy", avatar: "Właściciele domów", dreamOutcome: "" } });
    // The page saw nothing of the AI's yet: the member's words win over it, before and after it wrote there.
    const { offer: known } = kept;
    const base = { ...known, brief: { ...known.brief, avatar: "" } };
    const saved = await saveBrief(id, { ...base, brief: { ...base.brief, avatar: "Hotele", dreamOutcome: "Goście wracają" }, dropUpload: false }, memberId, base);
    expect(saved).toMatchObject({ ok: true, conflicts: [], kept: { offer: { brief: { avatar: "Hotele", dreamOutcome: "Goście wracają" } } } });
    ai.end();
    expect(await working).toBe("done");
    expect((await getBrief(id))?.brief).toMatchObject({ offerName: "Ogród bez pracy", avatar: "Hotele", dreamOutcome: "Goście wracają", ctaGoal: "Umówić wycenę", proof: "" });
  });

  it("are kept without what the database refuses in a text", async () => {
    const id = await newAd();
    const run = await start(id, {}, "details");
    const ask = (async ({ schema }: AiJsonInput<unknown>) => ({ ok: true, data: schema.parse({ ...ANSWER, avatar: "Właściciele\0 domów", dreamOutcome: "Zielony\ud83d trawnik" }), provider: "runware", model: "m:x", costUsd: 0.01 })) as never;
    expect(await runWriting(run, { ask })).toBe("done");
    expect((await getBrief(id))?.brief).toMatchObject({ avatar: "Właściciele domów", dreamOutcome: "Zielony\ufffd trawnik" });
  });

  it("asked for again never touch what a member typed or corrected, for the same offer too", async () => {
    const id = await newAd({ proof: "400 ogrodów" });
    const first = detailsAi(ANSWER);
    first.end();
    await writeNow(id, memberId, { kind: "details", ask: first.ask });
    const { offer: known } = (await seen(id)).kept;
    await saveBrief(id, { ...known, brief: { ...known.brief, avatar: "Właściciele domów z dużym ogrodem" }, dropUpload: false }, memberId, known);
    const again = detailsAi({ offerName: "Inna nazwa", avatar: "Inni", proof: "Inne dowody", dreamOutcome: "Inny efekt" });
    again.end();
    await writeNow(id, memberId, { kind: "details", ask: again.ask });
    expect((await getBrief(id))?.brief).toMatchObject({ offer: OFFER, offerName: "Inna nazwa", avatar: "Właściciele domów z dużym ogrodem", proof: "400 ogrodów", dreamOutcome: "Inny efekt" });
  });

  it("asked for again after the offer changed are written anew where they were the AI's, and are not used in texts before that", async () => {
    const id = await newAd({ guarantee: "Zwrot pieniędzy" });
    const first = detailsAi(ANSWER);
    first.end();
    await writeNow(id, memberId, { kind: "details", ask: first.ask });
    const { offer: known } = (await seen(id)).kept;
    await saveBrief(id, { ...known, brief: { ...known.brief, offer: "Budujemy baseny", avatar: "Hotele" }, dropUpload: false }, memberId, known);
    const { kept } = await seen(id);
    expect(kept).toMatchObject({ filledFor: OFFER, offer: { brief: { offerName: "Ogród bez pracy", avatar: "Hotele" } } });
    const ai = provider();
    ai.end(whole);
    await writeNow(id, memberId, { text: ai.text });
    expect(ai.calls[0].user).toContain("Hotele");
    expect(ai.calls[0].user).toContain("Zwrot pieniędzy");
    expect(ai.calls[0].user).not.toContain("Ogród bez pracy");
    // Something it wrote for gardens has no answer for pools: gone with the rest of it.
    const again = detailsAi({ offerName: "Basen w miesiąc", avatar: "Kto inny", guarantee: "Żadna" });
    again.end();
    await writeNow(id, memberId, { kind: "details", ask: again.ask });
    expect(await getBrief(id)).toMatchObject({ name: "Basen w miesiąc", brief: { offerName: "Basen w miesiąc", avatar: "Hotele", guarantee: "Zwrot pieniędzy", dreamOutcome: "", ctaGoal: "" } });
  });

  it("asked for together with the texts are in them", async () => {
    const id = await newAd();
    const details = detailsAi(ANSWER);
    const ai = provider();
    ai.end(whole);
    const runs = [runWriting(await start(id, {}, "details"), { ask: details.ask, saveMs: 5 }), runWriting(await start(id), { text: ai.text, saveMs: 5 })];
    details.end();
    await Promise.all(runs);
    expect(ai.calls[0].user).toContain("Umówić wycenę");
    expect((await seen(id)).kept.stale).toBe(false);
  });

  it("need the AI the team chose", async () => {
    const id = await newAd();
    await db.insert(appSetting).values({ name: "ai_text", value: JSON.stringify({ provider: "openrouter", model: "google/x" }) });
    expect(await startWriting(id, "details", memberId, async () => true, {}, queue)).toEqual({ ok: false, error: "ai_not_configured" });
    await db.delete(appSetting).where(eq(appSetting.name, "runware"));
    expect(await startWriting(id, "texts", memberId, async () => true, {}, queue)).toEqual({ ok: false, error: "ai_not_configured" });
  });
});

describe("what a member types", () => {
  it("in two windows: other fields go together, the same one is a conflict and stays as it was saved first", async () => {
    const id = await newAd({ avatar: "Firmy" });
    const { offer: known } = (await seen(id)).kept;
    const change = (brief: Partial<Offer["brief"]>) => ({ ...known, brief: { ...known.brief, ...brief }, dropUpload: false });
    expect(await saveBrief(id, change({ avatar: "Hotele", proof: "400 ogrodów" }), memberId, known)).toMatchObject({ conflicts: [] });
    const second = await saveBrief(id, change({ avatar: "Szkoły", bonuses: "Przegląd" }), memberId, known);
    expect(second).toMatchObject({ ok: true, conflicts: ["avatar"], kept: { offer: { brief: { avatar: "Hotele", proof: "400 ogrodów", bonuses: "Przegląd" } } } });
  });

  it("tried with another goal, an ad gets its place back with the first one", async () => {
    const id = await newAd();
    const start = { dailyBudget: "80", countries: ["PL"], ageMin: 20, ageMax: 60 };
    await keepFlow(id, { start }, memberId);
    await saveBrief(id, { ...offer(), goal: "traffic" }, memberId);
    await saveBrief(id, { ...offer(), goal: "sales" }, memberId);
    expect((await getBrief(id))?.flow).toMatchObject({ goal: "sales", start: null });
    await saveBrief(id, { ...offer(), goal: "leads" }, memberId);
    expect((await getBrief(id))?.flow).toMatchObject({ goal: "leads", start });
  });

  it("into a text is one version however often it is saved, never over another window's, and its picture waits", async () => {
    const id = await newAd();
    const ai = provider();
    ai.end(whole);
    const written = await writeNow(id, memberId, { text: ai.text });
    if (!written.ok) throw new Error(written.error);
    const first = await keepText(id, memberId, { versionId: written.versionId, adIndex: 0, text: words(1), knownPick: null });
    if (!first.ok || !first.pick) throw new Error("not kept");
    expect(first.pick).toEqual({ versionId: written.versionId, adIndex: 0 });
    let pick = first.pick;
    for (const headline of ["Mój", "Mój nagł", "Mój nagłówek"]) {
      const kept = await keepText(id, memberId, { versionId: pick.versionId, adIndex: 0, text: words(1, headline), knownPick: pick });
      if (!kept.ok || !kept.pick) throw new Error("not kept");
      pick = kept.pick;
    }
    expect((await getBrief(id))?.versions.map((v) => [v.n, v.pkg.ads[0].headline])).toEqual([[2, "Mój nagłówek"], [1, "Nagłówek 1"]]);
    // The other window still knows the first pick.
    expect(await keepText(id, memberId, { versionId: written.versionId, adIndex: 0, text: words(1, "Inny"), knownPick: first.pick })).toEqual({ ok: false, error: "changed_elsewhere" });
    // The same words again, because an answer was lost: no conflict.
    expect(await keepText(id, memberId, { versionId: written.versionId, adIndex: 0, text: words(1, "Mój nagłówek"), knownPick: first.pick })).toEqual({ ok: true, pick });

    const [{ id: imageId }] = await db.insert(adImage).values({ briefId: id, copyVersionId: pick.versionId, adIndex: 0, model: "m", format: "square", width: 1, height: 1, prompt: "p", taskUuid: randomUUID(), status: "done" }).returning({ id: adImage.id });
    await keepFlow(id, { imageId }, memberId);
    const other = await keepText(id, memberId, { versionId: pick.versionId, adIndex: 1, text: words(2), knownPick: pick });
    expect((await getBrief(id))?.flow.imageId).toBeNull();
    await keepText(id, memberId, { versionId: pick.versionId, adIndex: 0, text: words(1, "Mój nagłówek"), knownPick: other.ok ? other.pick : null });
    expect((await getBrief(id))?.flow.imageId).toBe(imageId);
    // A version with a picture stays when its text is corrected again.
    await keepText(id, memberId, { versionId: pick.versionId, adIndex: 0, text: words(1, "Nowy"), knownPick: pick });
    expect((await getBrief(id))?.versions).toHaveLength(3);
    expect((await getBrief(id))?.flow.imageId).toBe(imageId);
  });

  it("right before the page closed goes on top of what the same page still had on its way, and only of that", async () => {
    const id = await newAd();
    const base = (await seen(id)).kept.offer;
    const typed = (avatar: string) => ({ ...base, brief: { ...base.brief, avatar } });
    await saveBrief(id, { ...typed("Pierwsze"), dropUpload: false }, memberId, base);
    expect(await saveBrief(id, { ...typed("Pierwsze i drugie"), dropUpload: false }, memberId, base, typed("Pierwsze"))).toMatchObject({ ok: true, conflicts: [] });
    expect((await getBrief(id))?.brief.avatar).toBe("Pierwsze i drugie");
    expect(await saveBrief(id, { ...typed("Trzecie"), dropUpload: false }, memberId, base, typed("Pierwsze"))).toMatchObject({ ok: true, conflicts: ["avatar"] });

    const ai = provider();
    ai.end(whole);
    const written = await writeNow(id, memberId, { text: ai.text });
    if (!written.ok) throw new Error(written.error);
    const at = { versionId: written.versionId, adIndex: 0, knownPick: null };
    await keepText(id, memberId, { ...at, text: words(1, "Pierwszy") });
    const sent = { adIndex: 0, text: words(1, "Pierwszy") };
    expect(await keepText(id, memberId, { ...at, text: words(1, "Drugi"), sent })).toMatchObject({ ok: true });
    expect((await getBrief(id))?.versions[0].pkg.ads[0].headline).toBe("Drugi");
    expect(await keepText(id, memberId, { ...at, text: words(1, "Trzeci"), sent })).toEqual({ ok: false, error: "changed_elsewhere" });
    // Sent in the middle of a sentence, it ended with a space, which a version does not keep.
    const spaced = { adIndex: 0, text: words(1, "Drugi ") };
    expect(await keepText(id, memberId, { ...at, text: words(1, "Drugi raz"), sent: spaced })).toMatchObject({ ok: true });
  });

  it("without the AI waits as the member's own until it is a text", async () => {
    const id = await newAd();
    const half = { ...words(1), headline: "" };
    expect(await keepText(id, memberId, { versionId: null, adIndex: null, text: half, knownText: null })).toEqual({ ok: true, pick: null });
    expect((await seen(id)).own).toEqual(half);
    expect(await chooseText(id, memberId, { versionId: null, adIndex: null, text: half })).toEqual({ ok: false, error: "invalid" });
    expect(await chooseText(id, memberId, { versionId: null, adIndex: null, text: words(1) })).toMatchObject({ ok: true });
    expect((await seen(id)).own).toBeNull();
    expect(await db.select({ id: adBrief.id }).from(adBrief)).toHaveLength(1);
  });
});
