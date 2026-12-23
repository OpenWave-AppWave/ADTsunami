import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import Link from "next/link";
import { notFound } from "next/navigation";
import { PageHeader } from "@/components/page-header";
import { loadAdEdit } from "@/lib/ad-content-edit";
import { withoutQueryValues } from "@/lib/db";
import { safeNext } from "@/lib/redirects";
import { requireMember } from "@/lib/session";
import { Refusal } from "../../../refusal";
import { AdForm } from "./ad-form";

type Props = { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> };

export async function generateMetadata(): Promise<Metadata> {
  await requireMember();
  return { title: (await getTranslations("adContent"))("title") };
}

/** Edits one ad (feature 022): what it shows, read live from Meta, beside a preview; then a review before anything is written. */
export default async function EditAdPage({ params, searchParams }: Props) {
  const { user } = await requireMember();
  const { id } = await params;
  if (!/^\d{1,32}$/.test(id)) notFound();
  const [{ from }, loaded, t, common] = await Promise.all([searchParams, withoutQueryValues(loadAdEdit(user.id, id)), getTranslations("adContent"), getTranslations("adEdit")]);
  if (!loaded.ok && loaded.error === "not_found") notFound();
  const form = loaded.ok ? loaded.form : null;
  // Back to the view the member came from: a list with its filters, the campaign's page or the ad's.
  const asked = safeNext(typeof from === "string" ? from : null);
  const back = /^\/(campaigns(\?|\/\d+$|$)|ads\/\d+$)/.test(asked) ? asked : `/ads/${id}`;

  return (
    <div className="grid gap-10">
      <div className="grid gap-3">
        <Link href={back} className="w-fit text-sm text-text-secondary underline-offset-4 hover:text-foreground hover:underline">
          {common("back")}
        </Link>
        <PageHeader
          title={form ? <span className="[overflow-wrap:anywhere]">{form.name}</span> : t("title")}
          description={form && <span className="[overflow-wrap:anywhere]">{t("where", { campaign: form.campaign, account: form.account.name })}</span>}
        />
      </div>
      {form ? <AdForm form={form} back={back} /> : <Refusal refused={loaded.ok ? null : loaded} />}
    </div>
  );
}
