"use client";

import { useTranslations } from "next-intl";
import { useToast } from "@/components/toast";
import { useErrorText } from "@/lib/error-text";
import { useLongTask } from "@/lib/use-long-task";
import { retryPagesAction } from "../actions";
import { answered, FOLLOWED, focusOn } from "../browser";
import { LibraryProblem } from "../problem";

/** Why the followed companies are not read, with another try for what a member may have put right at Zernio. */
export function RetryProblem({ error }: { error: string }) {
  const t = useTranslations("inspirations.problems");
  const errorText = useErrorText();
  const toast = useToast();
  const [pending, start] = useLongTask();
  const retry = () =>
    start(async () => {
      const result = await answered(retryPagesAction());
      if (result.ok) focusOn(FOLLOWED);
      toast(result.ok ? { title: t("retrying") } : { title: errorText(result.error), variant: "error" });
    });
  return <LibraryProblem error={error} until={null} onRetry={retry} pending={pending} />;
}
