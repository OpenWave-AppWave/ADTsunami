import { and, eq, isNotNull, sql } from "drizzle-orm";
import { adChange, type LeadAnswer } from "@/db/schema";
import { db } from "@/lib/db";
import { eachAlone } from "@/lib/each-alone";
import { humaniseAnswer } from "@/lib/lead-fields";
import { type FormWords, wordsOf } from "@/lib/lead-form";
import type { Tx } from "@/lib/team";

// A lead carries only the keys of what the person read. For a form made here the texts are in the change that created it.
const madeHere = and(eq(adChange.objectType, "form"), eq(adChange.field, "create"), eq(adChange.state, "applied"));

export async function formWords(formId: string | null, conn: Tx | typeof db = db): Promise<FormWords | null> {
  if (!formId) return null;
  // The texts the lead's person read: a form in Meta never changes, nor does this row; a corrected copy has its own id.
  const [made] = await conn
    .select({ body: adChange.after })
    .from(adChange)
    .where(and(madeHere, eq(adChange.readBack, formId)));
  return made ? wordsOf(made.body) : null;
}

const FILLED_AT_ONCE = 500;
/**
 * Gives leads of forms made here the whole questions where they have only the words of a key: leads stored before
 * questions were kept whole, or before anybody knew that the form is ours. Answers stay as they are, erased leads are
 * left out, and one that something else holds waits for the next round. The number of leads it changed.
 */
export async function fillQuestions(signal?: AbortSignal): Promise<number> {
  const forms = await db.select({ id: adChange.readBack, body: adChange.after }).from(adChange).where(and(madeHere, isNotNull(adChange.readBack)));
  let filled = 0;
  await eachAlone("lead-questions: a form", forms, async ({ id, body }) => {
    const texts = JSON.stringify(Object.fromEntries([...wordsOf(body).questions].map(([key, { text }]) => [key, text])));
    for (let changed = FILLED_AT_ONCE; changed === FILLED_AT_ONCE; filled += changed) {
      signal?.throwIfAborted();
      const { rowCount } = await db.execute(sql`
        with due as (
          select id from lead where form_id = ${id} and erased_at is null
            and exists (select 1 from jsonb_array_elements(answers) a where ${texts}::jsonb->>(a->>'key') <> a->>'question')
          limit ${FILLED_AT_ONCE} for update skip locked)
        update lead l set answers = (
          select jsonb_agg(a || jsonb_build_object('question', coalesce(${texts}::jsonb->>(a->>'key'), a->>'question')) order by n)
          from jsonb_array_elements(l.answers) with ordinality as given(a, n))
        from due where l.id = due.id`);
      changed = rowCount ?? 0;
    }
  }, signal);
  return filled;
}

/** A question and its answer as the person read them; words made of the keys where the form is not ours. */
export function answerInWords(words: FormWords | null, { key, question, answer }: LeadAnswer) {
  const asked = words?.questions.get(key);
  return {
    question: asked?.text ?? (question || key),
    answer: answer.split(", ").every((part) => asked?.options.has(part)) ? answer.split(", ").map((part) => asked?.options.get(part)).join(", ") : humaniseAnswer(answer),
  };
}
