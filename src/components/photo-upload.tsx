"use client";

import { useTranslations } from "next-intl";
import { useId, useRef, useState } from "react";
import { FormMessage } from "@/components/form-message";
import { Button } from "@/components/ui/button";
import { MAX_PHOTO, MIN_PHOTO_SIDE } from "@/lib/ad-generator/constants";
import { useErrorText } from "@/lib/error-text";
import { useLongTask } from "@/lib/use-long-task";

/** Longer than any placement shows. */
const LONGEST_SIDE = 2160;

/**
 * The photo as it is sent. A JPEG is always drawn anew: a phone writes how to turn the photo into its metadata, which
 * the server removes. A PNG only when it is too large. What the browser cannot read goes as it is, and the server says why not.
 */
async function prepared(file: File): Promise<Blob> {
  if (file.type !== "image/jpeg" && file.size <= MAX_PHOTO) return file;
  const picture = await createImageBitmap(file).catch(() => null);
  if (!picture) return file;
  const [long, short] = [Math.max(picture.width, picture.height), Math.min(picture.width, picture.height)];
  const scale = Math.min(1, Math.max(LONGEST_SIDE / long, MIN_PHOTO_SIDE / short));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(picture.width * scale);
  canvas.height = Math.round(picture.height * scale);
  const draw = canvas.getContext("2d");
  if (!draw) return file;
  // JPEG has no transparency; without this it turns black.
  draw.fillStyle = "#fff";
  draw.fillRect(0, 0, canvas.width, canvas.height);
  draw.drawImage(picture, 0, 0, canvas.width, canvas.height);
  picture.close();
  const { promise, resolve } = Promise.withResolvers<Blob>();
  canvas.toBlob((blob) => resolve(blob ?? file), "image/jpeg", 0.92);
  return promise;
}

type Place = { versionId: string; adIndex: number };

/** Uploads a member's own photo for an ad (feature 022); `place`: the generated ad it belongs to, or what makes it first (null: it could not). */
export function PhotoUpload({ place, disabled, onUploaded }: { place?: Place | (() => Promise<Place | null>); disabled?: boolean; onUploaded: (id: string) => void }) {
  const t = useTranslations("photoUpload");
  const errorText = useErrorText();
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const [error, setError] = useState<string | null>(null);
  const [sending, startSending] = useLongTask();

  const upload = (file: File) =>
    startSending(async () => {
      setError(null);
      const at = typeof place === "function" ? await place() : place;
      if (at === null) return;
      const query = at ? `?${new URLSearchParams({ versionId: at.versionId, adIndex: String(at.adIndex) })}` : "";
      const response = await fetch(`/api/uploads/photos${query}`, { method: "POST", body: await prepared(file) }).catch(() => null);
      const result = (await response?.json().catch(() => null)) as { ok: true; id: string } | { ok: false; error: string } | null | undefined;
      if (result?.ok) onUploaded(result.id);
      else setError(errorText(result?.error ?? (response ? `http_${response.status}` : "network")));
    });

  return (
    <div className="grid justify-items-start gap-1.5">
      <input
        ref={input}
        type="file"
        accept="image/png,image/jpeg"
        hidden
        aria-label={t("choose")}
        onChange={(e) => {
          const file = e.target.files?.[0];
          // The same file can be chosen again after an error.
          e.target.value = "";
          if (file) upload(file);
        }}
      />
      <Button type="button" variant="secondary" pending={sending} disabled={disabled} aria-describedby={`${id}-help`} onClick={() => input.current?.click()}>
        {t("choose")}
      </Button>
      <p id={`${id}-help`} className="text-xs text-muted-foreground">
        {t("help", { min: MIN_PHOTO_SIDE })}
      </p>
      <FormMessage error={error} />
    </div>
  );
}
