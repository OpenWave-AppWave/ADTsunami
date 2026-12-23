import { and, eq } from "drizzle-orm";
import { adChange, type LeadAnswer } from "@/db/schema";
import { db } from "@/lib/db";
import { humaniseAnswer } from "@/lib/lead-fields";
import { type FormWords, wordsOf } from "@/lib/lead-form";
import type { Tx } from "@/lib/team";

// A lead carries only the keys of what the person read. For a form made here the texts are in the change that created it.

export async function formWords(formId: string | null, conn: Tx | typeof db = db): Promise<FormWords | null> {
  if (!formId) return null;
  // The texts the lead's person read: a form in Meta never changes, nor does this row; a corrected copy has its own id.
  const [made] = await conn
    .select({ body: adChange.after })
    .from(adChange)
    .where(and(eq(adChange.objectType, "form"), eq(adChange.field, "create"), eq(adChange.state, "applied"), eq(adChange.readBack, formId)));
  return made ? wordsOf(made.body) : null;
}

/** A question and its answer as the person read them; words made of the keys where the form is not ours. */
export function answerInWords(words: FormWords | null, { key, question, answer }: LeadAnswer) {
  const asked = words?.questions.get(key);
  return {
    question: asked?.text ?? (question || key),
    answer: answer.split(", ").every((part) => asked?.options.has(part)) ? answer.split(", ").map((part) => asked?.options.get(part)).join(", ") : humaniseAnswer(answer),
  };
}
