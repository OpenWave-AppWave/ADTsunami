/** The suite's live teal, for a team that chose no colour. */
export const DEFAULT_COLOR = "#00755a";
/** What stands in for a colour nobody could see on paper. */
const SLATE = "#494e52";

/** WCAG contrast of `#rrggbb` with the white sheet, 1 to 21. */
function contrast(hex: string) {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 1.05 / (0.2126 * r + 0.7152 * g + 0.0722 * b + 0.05);
}

/** The colour for bars and lines: the team's where it can be seen on white (WCAG 1.4.11, 3:1), else slate. */
export const markColor = (color: string | null) => (!color ? DEFAULT_COLOR : contrast(color) >= 3 ? color : SLATE);
