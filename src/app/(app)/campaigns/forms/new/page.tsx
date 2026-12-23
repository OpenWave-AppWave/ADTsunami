import type { Metadata } from "next";
import { getLocale, getTranslations } from "next-intl/server";
import Link from "next/link";
import { Suspense } from "react";
import { PageHeader } from "@/components/page-header";
import { TideProgress } from "@/components/tide-progress";
import { aiTextStatus } from "@/lib/ai-text";
import { withoutQueryValues } from "@/lib/db";
import { formRef, loadBuilder } from "@/lib/lead-forms";
import { requireMember } from "@/lib/session";
import { Refusal } from "../../refusal";
import { FormBuilder } from "./form-builder";

type Props = { searchParams: Promise<Record<string, string | string[] | undefined>> };

export async function generateMetadata({ searchParams }: Props): Promise<Metadata> {
  await requireMember();
  const { copy } = await searchParams;
  return { title: (await getTranslations("forms.builder"))(copy ? "titleCopy" : "title") };
}

/** The form builder (feature 022): an empty form, or `?copy=<form id>` (with `&page=` when it is known) as a corrected copy. */
export default async function NewFormPage({ searchParams }: Props) {
  const { user } = await requireMember();
  const [params, t] = await Promise.all([searchParams, getTranslations("forms.builder")]);
  const id = formRef.shape.id.safeParse(params.copy).data;
  const from = id ? { id, pageId: formRef.shape.pageId.safeParse(params.page).data ?? null } : null;
  return (
    <div className="grid grid-cols-1 gap-10">
      <div className="grid gap-3">
        <Link href="/campaigns/forms" className="w-fit text-sm text-text-secondary underline-offset-4 hover:text-foreground hover:underline">
          {t("back")}
        </Link>
        <PageHeader title={t(from ? "titleCopy" : "title")} description={t(from ? "whyCopy" : "description")} />
      </div>
      {/* Another form to start from is another builder. */}
      <Suspense key={id ?? ""} fallback={<TideProgress label={t(from ? "readingCopy" : "reading")} />}>
        <Builder memberId={user.id} from={from} />
      </Suspense>
    </div>
  );
}

async function Builder({ memberId, from }: { memberId: string; from: Parameters<typeof loadBuilder>[1] }) {
  const [start, ai, locale] = await Promise.all([withoutQueryValues(loadBuilder(memberId, from)), aiTextStatus(), getLocale()]);
  if (!start.ok) return <Refusal refused={start} />;
  if (start.problem) return <Refusal refused={{ error: start.problem }} />;
  // A form that cannot be read is said, never opened as an empty one under the name of a copy.
  if (start.copyProblem) return <Refusal refused={{ error: start.copyProblem }} />;
  return <FormBuilder pages={start.pages} copy={start.copy} locale={locale === "pl" ? "PL_PL" : "EN_US"} aiReady={ai.available.includes(ai.setting.provider)} />;
}
