// Synced from design-system/ by design-system/sync.mjs. Do not edit here: change the design system and sync.
import { cn } from "cn";

const COLORS = ["var(--chart-1)", "var(--chart-2)", "var(--chart-3)", "var(--chart-4)", "var(--chart-5)", "var(--chart-6)"];

/** FNV-1a, then a small PRNG: the same seed always draws the same blob in the same color. */
function random(seed: string) {
  let h = 0x811c9dc5;
  for (let i = 0; i < seed.length; i++) h = Math.imul(h ^ seed.charCodeAt(i), 0x01000193);
  return () => {
    h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d);
    h = Math.imul(h ^ (h >>> 12), 0x297a2d39);
    return ((h ^= h >>> 15) >>> 0) / 4294967296;
  };
}

/** A soft closed shape: points around the center at random radii, joined by a Catmull-Rom curve. */
export function blobPath(seed: string, points = 7) {
  const next = random(seed);
  const turn = next() * Math.PI * 2;
  const pts = Array.from({ length: points }, (_, i) => {
    const angle = turn + (i / points) * Math.PI * 2;
    const r = 15.5 + next() * 4;
    return [20 + r * Math.cos(angle), 20 + r * Math.sin(angle)] as const;
  });
  const at = (i: number) => pts[(i + points) % points];
  const f = (n: number) => n.toFixed(2);
  let d = `M${f(pts[0][0])},${f(pts[0][1])}`;
  for (let i = 0; i < points; i++) {
    const [p0, p1, p2, p3] = [at(i - 1), at(i), at(i + 1), at(i + 2)];
    d += `C${f(p1[0] + (p2[0] - p0[0]) / 6)},${f(p1[1] + (p2[1] - p0[1]) / 6)} ${f(p2[0] - (p3[0] - p1[0]) / 6)},${f(p2[1] - (p3[1] - p1[1]) / 6)} ${f(p2[0])},${f(p2[1])}`;
  }
  return `${d}Z`;
}

/**
 * The person's own colour with their initial: decorative, so the name next to it is what screen readers hear. `seed`
 * is a stable id (contact or member), `label` the name or address the initial comes from. Almanach: a square plate,
 * a quiet tint of one series colour inside a rule of the same colour (nothing is round but the radio and the live dot).
 * The colour is the recognition cue; the v1 blob shape is kept as `blobPath` for callers that draw it.
 */
export function BlobAvatar({ seed, label, size = 32, className }: { seed: string; label: string; size?: number; className?: string }) {
  const color = COLORS[Math.floor(random(`${seed}:color`)() * COLORS.length)];
  const initial = Array.from(label.trim())[0]?.toLocaleUpperCase() ?? "?";
  return (
    <span
      aria-hidden="true"
      className={cn("inline-grid shrink-0 place-items-center rounded-sm font-medium text-foreground", className)}
      style={{
        width: size,
        height: size,
        fontSize: Math.max(11, Math.round(size * 0.42)),
        backgroundColor: `color-mix(in oklch, ${color} 16%, transparent)`,
        boxShadow: `inset 0 0 0 1px color-mix(in oklch, ${color} 55%, transparent)`,
      }}
    >
      {initial}
    </span>
  );
}
