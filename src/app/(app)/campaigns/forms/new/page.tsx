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

/** The form builder (feature 022): an empty form, or `?copy=<form id>` (with `&page=` when it is known) as a corrected copy; `?back=` is the ad it is made for. */
export default async function NewFormPage({ searchParams }: Props) {
  const { user } = await requireMember();
  const [params, t, one] = await Promise.all([searchParams, getTranslations("forms.builder"), getTranslations("oneAd")]);
  const page = formRef.shape.pageId.safeParse(params.page).data ?? null;
  // From an ad that waits for a form (feature 035), and back to it.
  const back = typeof params.back === "string" && /^\/campaigns\/new-ad\/\d{1,32}(\?ad=[0-9a-f-]{36})?$/.test(params.back) ? params.back : null;
  const id = formRef.shape.id.safeParse(params.copy).data;
  const from = id ? { id, pageId: page } : null;
  return (
    <div className="grid grid-cols-1 gap-10">
      <div className="grid gap-3">
        <Link href={back ?? "/campaigns/forms"} className="w-fit text-sm text-text-secondary underline-offset-4 hover:text-foreground hover:underline">
          {back ? one("backToAd") : t("back")}
        </Link>
        <PageHeader title={t(from ? "titleCopy" : "title")} description={t(from ? "whyCopy" : "description")} />
      </div>
      {/* Another form to start from is another builder. */}
      <Suspense key={id ?? ""} fallback={<TideProgress label={t(from ? "readingCopy" : "reading")} />}>
        <Builder memberId={user.id} from={from} page={page} back={back} />
      </Suspense>
    </div>
  );
}

async function Builder({ memberId, from, page, back }: { memberId: string; from: Parameters<typeof loadBuilder>[1]; page: string | null; back: string | null }) {
  const [start, ai, locale] = await Promise.all([withoutQueryValues(loadBuilder(memberId, from)), aiTextStatus(), getLocale()]);
  if (!start.ok) return <Refusal refused={start} />;
  if (start.problem) return <Refusal refused={{ error: start.problem }} />;
  // A form that cannot be read is said, never opened as an empty one under the name of a copy.
  if (start.copyProblem) return <Refusal refused={{ error: start.copyProblem }} />;
  return <FormBuilder pages={start.pages} page={page} back={back} copy={start.copy} locale={locale === "pl" ? "PL_PL" : "EN_US"} aiReady={ai.available.includes(ai.setting.provider)} />;
}
