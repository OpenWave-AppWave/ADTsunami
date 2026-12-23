import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import Link from "next/link";
import { notFound } from "next/navigation";
import { PageHeader } from "@/components/page-header";
import { type EditTarget, loadEdit } from "@/lib/ad-edit";
import { withoutQueryValues } from "@/lib/db";
import { safeNext } from "@/lib/redirects";
import { requireMember } from "@/lib/session";
import { Refusal } from "../../../refusal";
import { EditForm } from "./edit-form";

type Props = { params: Promise<{ type: string; id: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> };

const backLink = "w-fit text-sm text-text-secondary underline-offset-4 hover:text-foreground hover:underline";

async function targetOf(params: Props["params"]): Promise<EditTarget> {
  const { type, id } = await params;
  if ((type !== "campaign" && type !== "adset") || !/^\d{1,32}$/.test(id)) notFound();
  return { type, id };
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  await requireMember();
  const { type } = await targetOf(params);
  return { title: (await getTranslations("adEdit"))("title", { type }) };
}

/** Edits one campaign or ad set (feature 022): its settings read live from Meta, then a review before anything is written. */
export default async function EditPage({ params, searchParams }: Props) {
  const { user } = await requireMember();
  const target = await targetOf(params);
  const [{ from }, loaded, t] = await Promise.all([searchParams, withoutQueryValues(loadEdit(user.id, target)), getTranslations("adEdit")]);
  if (!loaded.ok && loaded.error === "not_found") notFound();
  const form = loaded.ok ? loaded.form : null;
  // Back to the view the member came from: a list with its filters, or the campaign's page.
  const asked = safeNext(typeof from === "string" ? from : null);
  const list = new URLSearchParams(form ? { account: form.account.id, ...(form.type === "adset" && { level: "adset", campaign: form.campaign.id }) } : {});
  const back = /^\/campaigns(\?|\/\d+$|$)/.test(asked) ? asked : `/campaigns?${list}`;

  return (
    <div className="grid max-w-3xl gap-10">
      <div className="grid gap-3">
        <Link href={back} className={backLink}>
          {t("back")}
        </Link>
        <PageHeader
          title={form ? <span className="[overflow-wrap:anywhere]">{form.name}</span> : t("title", { type: target.type })}
          description={form && <span className="[overflow-wrap:anywhere]">{t("where", { type: form.type, campaign: form.campaign.name, account: form.account.name })}</span>}
        />
      </div>
      {form ? <EditForm form={form} back={back} /> : <Refusal refused={loaded.ok ? null : loaded} />}
    </div>
  );
}
