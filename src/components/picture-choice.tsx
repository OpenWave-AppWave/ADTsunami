import type { ReactNode } from "react";
import { Radio } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";

/** A labelled control in a row of fields (Select, DateField with a help line). */
export function Control({ id, label, help, children }: { id: string; label: string; help?: ReactNode; children: ReactNode }) {
  return (
    <div className="grid min-w-0 content-start gap-1.5">
      <Label htmlFor={id}>{label}</Label>
      {children}
      {help && (
        <p id={`${id}-help`} className="text-xs text-muted-foreground">
          {help}
        </p>
      )}
    </div>
  );
}

/**
 * The images to choose from, as a grid of cells: the chosen cell is printed in reverse (ink plate, paper type), the
 * system's mark for a choice in a grid. Real radios underneath, so the choice is announced and reachable by arrows.
 */
export function ImageChoice({ name, legend, images, value, onChange, optionLabel, disabled }: { name: string; legend: string; images: { id: string }[]; value: string; onChange: (id: string) => void; optionLabel: (n: number) => string; disabled?: boolean }) {
  return (
    <fieldset className="grid gap-2" disabled={disabled}>
      <legend className="mb-2 text-sm font-medium">{legend}</legend>
      <div className="flex flex-wrap gap-2">
        {images.map((img, n) => (
          <label
            key={img.id}
            className="grid w-24 cursor-pointer gap-1.5 rounded-xs p-1 text-xs transition-colors duration-150 has-[:checked]:bg-foreground has-[:checked]:text-background [&:not(:has(:checked))]:hover:bg-accent"
          >
            {/* The image route needs the member's session cookie and serves fixed image bytes; next/image adds nothing. */}
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={`/api/generator/images/${img.id}`} alt="" loading="lazy" className="aspect-square w-full rounded-xs bg-muted object-cover outline -outline-offset-1 outline-border" />
            <span className="flex items-center gap-1.5 px-0.5 pb-0.5">
              <Radio name={name} checked={value === img.id} onChange={() => onChange(img.id)} />
              {optionLabel(n + 1)}
            </span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}
