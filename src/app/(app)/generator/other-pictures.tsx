"use client";

import { useTranslations } from "next-intl";
import { AdImage } from "@/components/ad-parts";
import { Button } from "@/components/ui/button";

/** The team's best ads whose picture a new ad can take. */
export function OtherPictures({ others, disabled, onTake }: { others: { id: string; name: string }[]; disabled: boolean; onTake: (adId: string) => void }) {
  const t = useTranslations("newAd.image.others");
  return (
    <ul className="grid grid-cols-[repeat(auto-fill,minmax(8rem,1fr))] gap-3">
      {others.map((ad) => (
        <li key={ad.id} className="grid content-start gap-1.5 text-xs">
          <AdImage adId={ad.id} image="media" alt="" className="aspect-square h-auto w-full" />
          <span className="truncate">{ad.name}</span>
          <Button type="button" variant="secondary" size="sm" className="w-fit" disabled={disabled} onClick={() => onTake(ad.id)}>
            {t("use")}
            <span className="sr-only">: {ad.name}</span>
          </Button>
        </li>
      ))}
    </ul>
  );
}
