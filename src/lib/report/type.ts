import { Font } from "@react-pdf/renderer";
import arabic from "./fonts/IBMPlexSansArabic-Regular.ttf";
import hebrew from "./fonts/IBMPlexSansHebrew-Regular.ttf";
import medium from "./fonts/IBMPlexSans-Medium.ttf";
import regular from "./fonts/IBMPlexSans-Regular.ttf";
import emoji from "./fonts/NotoEmoji-Regular.ttf";

// The suite's face (DESIGN.md, Type) with the scripts and emoji that turn up in names. They travel in the bundle.
const FACES = { "Plex Sans": regular, "Plex Arabic": arabic, "Plex Hebrew": hebrew, "Noto Emoji": emoji };
export const FAMILY = Object.keys(FACES);

type Face = { hasGlyphForCodePoint(codePoint: number): boolean; layout(text: string): { advanceWidth: number }; unitsPerEm: number };
const faceOf = (fontFamily: string, fontWeight: 400 | 500) => Font.getFont({ fontFamily, fontWeight })?.data as unknown as Face;

/** Registers the faces; nothing can be measured or drawn before. */
export async function loadFonts() {
  for (const [family, src] of Object.entries(FACES)) Font.register({ family, fonts: [{ src, fontWeight: 400 }, { src: family === "Plex Sans" ? medium : src, fontWeight: 500 }] });
  for (const fontFamily of FAMILY) for (const fontWeight of [400, 500] as const) await Font.load({ fontFamily, fontWeight });
  // Lines are broken by `Lines`; without this the library would split Polish words into English syllables.
  Font.registerHyphenationCallback((word) => [word]);
}

/** The face that draws a character, or -1: no face can. */
const faceFor = (codePoint: number, weight: 400 | 500) => FAMILY.findIndex((family) => faceOf(family, weight).hasGlyphForCodePoint(codePoint));

/** Text with "?" for what none of the faces can draw (Chinese, say): the library would print other letters there. */
export const printable = (text: string) =>
  Array.from(text, (character) => {
    const codePoint = character.codePointAt(0) as number;
    // Variation selectors only choose between two looks of the character before.
    if (codePoint >= 0xfe00 && codePoint <= 0xfe0f) return "";
    return faceFor(codePoint, 400) < 0 ? "?" : character;
  }).join("");

export function widthOf(text: string, size: number, weight: 400 | 500 = 400) {
  let width = 0;
  let run = "";
  let face = 0;
  const add = () => {
    if (run) width += faceOf(FAMILY[face], weight).layout(run).advanceWidth / faceOf(FAMILY[face], weight).unitsPerEm;
    run = "";
  };
  for (const character of text) {
    const next = Math.max(0, faceFor(character.codePointAt(0) as number, weight));
    if (next !== face) add();
    face = next;
    run += character;
  }
  add();
  return width * size;
}

/** The first of `sizes` (largest first) in which `text` fits `width`, else the last. */
export const fitted = (text: string, width: number, sizes: number[], weight: 400 | 500 = 400) => sizes.find((size) => widthOf(text, size, weight) <= width) ?? (sizes.at(-1) as number);

/** Where a word longer than a line breaks: after its own marks ("PL_2026_Leady"), then anywhere. */
function pieces(word: string, width: number, size: number, weight: 400 | 500) {
  const whole = word.split(/(?<=[-_/|.,+&])/);
  return whole.flatMap((part) => (widthOf(part, size, weight) <= width ? [part] : (part.match(/.{1,3}/gu) ?? [part])));
}

/**
 * The text in lines that fit `width`. The library's own breaking squeezes the spaces of a line to get one more word in and
 * lets a long word run over the edge.
 */
export function wrapped(text: string, width: number, size: number, weight: 400 | 500 = 400) {
  const space = widthOf(" ", size, weight);
  const lines: string[] = [];
  let line = "";
  let used = 0;
  const put = (part: string, gap: number) => {
    const wide = widthOf(part, size, weight);
    if (line && used + gap + wide > width) {
      lines.push(line);
      line = "";
    }
    used = line ? used + gap + wide : wide;
    line += (line && gap ? " " : "") + part;
  };
  for (const word of text.split(" ")) {
    if (widthOf(word, size, weight) <= width) put(word, space);
    else pieces(word, width, size, weight).forEach((part, i) => put(part, i ? 0 : space));
  }
  return [...lines, line].join("\n");
}

/** One line of at most `width` points, with "…" for what is left out. */
export function cut(text: string, width: number, size: number) {
  if (widthOf(text, size) <= width) return text;
  const characters = Array.from(text);
  while (characters.length && widthOf(`${characters.join("")}…`, size) > width) characters.pop();
  return `${characters.join("").trimEnd()}…`;
}
