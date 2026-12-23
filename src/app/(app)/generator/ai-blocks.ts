import { getFormatter, getTranslations } from "next-intl/server";
import { runwareStatus } from "@/lib/ad-generator/service";
import { textWriter } from "@/lib/ad-generator/flow";
import type { AiBlock } from "./parts";

/** Why the AI cannot write texts or draw pictures now, and where that is changed; null when it can. */
export async function aiBlocks(): Promise<{ texts: AiBlock; pictures: AiBlock }> {
  const [writer, runware, t, format] = await Promise.all([textWriter(), runwareStatus(), getTranslations("newAd.ai"), getFormatter()]);
  let spent: AiBlock = null;
  if (runware && runware.monthSpentUsd >= runware.budgetUsd) {
    const resets = new Date(runware.monthStartsAt);
    resets.setUTCMonth(resets.getUTCMonth() + 1);
    spent = { text: t("budget", { date: format.dateTime(resets, { dateStyle: "medium", timeZone: "UTC" }) }), href: "/integrations#runware" };
  }
  return {
    texts: writer === null ? { text: t("noTexts"), href: "/integrations#runware" } : writer === "runware" ? spent : null,
    pictures: runware ? spent : { text: t("noPictures"), href: "/integrations#runware" },
  };
}
