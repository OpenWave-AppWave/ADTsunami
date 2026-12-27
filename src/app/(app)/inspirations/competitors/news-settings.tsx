"use client";

import { useTranslations } from "next-intl";
import Link from "next/link";
import { useState } from "react";
import { useToast } from "@/components/toast";
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/checkbox";
import type { LibraryNews } from "@/lib/ad-library";
import { useErrorText } from "@/lib/error-text";
import { useLongTask } from "@/lib/use-long-task";
import { saveLibraryNewsAction } from "../actions";
import { answered } from "../browser";

const CHANNELS = ["mail", "slack"] as const;

/** Where the daily message goes: each switch takes effect at once, on after a question, so that pressing "off" twice stays off. */
export function NewsSettings({ news, slackSet }: { news: LibraryNews; slackSet: boolean }) {
  const t = useTranslations("inspirations.news");
  const errorText = useErrorText();
  const toast = useToast();
  const common = useTranslations("common");
  const [on, setOn] = useState(news);
  // Kept while the dialog fades out.
  const [asked, setAsked] = useState<(typeof CHANNELS)[number]>("mail");
  const [asking, setAsking] = useState(false);
  const [, start] = useLongTask();
  const set = (channel: keyof LibraryNews, value: boolean) =>
    start(async () => {
      setOn((now) => ({ ...now, [channel]: value }));
      const result = await answered(saveLibraryNewsAction({ [channel]: value }));
      if (result.ok) return;
      setOn((now) => ({ ...now, [channel]: !value }));
      toast({ title: errorText(result.error), variant: "error" });
    });
  return (
    <>
      <ul className="grid gap-4">
        {CHANNELS.map((channel) => {
          // It can always be switched off, also when Slack is gone.
          const off = channel === "slack" && !slackSet && !on.slack;
          return (
            <li key={channel} className="grid gap-0.5">
              <label className="flex min-h-8 w-fit cursor-pointer items-center gap-2 text-sm font-medium has-disabled:cursor-not-allowed has-disabled:text-disabled">
                <Switch checked={on[channel]} disabled={off} aria-describedby={`news-${channel}-help`} onChange={(e) => {
                    if (!e.target.checked) return set(channel, false);
                    setAsked(channel);
                    setAsking(true);
                  }}
                />
                {t(channel)}
              </label>
              {/* Under the label's text: the switch is 28 px, the gap 8. */}
              <p id={`news-${channel}-help`} className="pl-9 text-xs text-muted-foreground">
                {t(`${channel}Help`)}{" "}
                {channel === "slack" && !slackSet && (
                  <>
                    {t("noSlack")}{" "}
                    <Link href="/settings/leads#slack" className="text-foreground underline underline-offset-4">
                      {t("setSlack")}
                    </Link>
                  </>
                )}
              </p>
            </li>
          );
        })}
      </ul>
      <AlertDialog open={asking} onOpenChange={setAsking}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("askTitle")}</AlertDialogTitle>
            <AlertDialogDescription>
              {t(asked)}. {t(`${asked}Help`)}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel type="button">{common("cancel")}</AlertDialogCancel>
            <Button
              type="button"
              onClick={() => {
                setAsking(false);
                set(asked, true);
              }}
            >
              {t("turnOn")}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
