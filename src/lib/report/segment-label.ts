export type SegmentDimension = "placement" | "age" | "gender";

/** A segment of Meta's split in words: `known` finds the word under `ads.breakdown`, `name` writes a key nobody has a word for. */
export function segmentLabel(dimension: SegmentDimension, key: string, known: (path: string) => string | null, name: (key: string) => string): string {
  const word = (group: string, value: string) => (/^\w+$/.test(value) ? known(`ads.breakdown.${group}.${value}`) : null) ?? name(value.replaceAll("_", " "));
  if (dimension !== "placement") return word(dimension === "age" ? "ages" : "genders", key);
  const [platform, position] = key.split(":");
  return [word("platforms", platform), position && word("positions", position)].filter(Boolean).join(", ");
}
