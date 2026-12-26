"use client";

import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { authClient } from "@/lib/auth-client";
import { forgetUnsavedAds } from "@/lib/unsaved-ad";

export function SignOutButton() {
  const t = useTranslations("common");
  const router = useRouter();
  return (
    <Button
      variant="secondary"
      onClick={async () => {
        await authClient.signOut();
        forgetUnsavedAds();
        router.refresh();
      }}
    >
      {t("signOut")}
    </Button>
  );
}
