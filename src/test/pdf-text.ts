import { inflateSync } from "node:zlib";

/** The text of each page of a PDF that `renderReport` made (tests only): one line per piece of text, in drawing order. */
export function pdfPages(pdf: Buffer): string[] {
  const objects = new Map([...pdf.toString("latin1").matchAll(/(\d+) 0 obj\n([\s\S]*?)\nendobj/g)].map((m) => [m[1], m[2]]));
  const object = (id: string | undefined) => objects.get(id ?? "") ?? "";
  const stream = (body: string) => inflateSync(Buffer.from(body.slice(body.indexOf("stream\n") + 7, body.lastIndexOf("\nendstream")), "latin1")).toString("latin1");
  const letters = (font: string) => {
    const map = new Map<string, string>();
    const table = object(/\/ToUnicode (\d+)/.exec(font)?.[1]);
    // The library's own Helvetica has none: no text is set in it.
    if (!table) return map;
    for (const [, from, list] of stream(table).matchAll(/<(\w+)> <\w+> \[(.*?)\]/g))
      [...list.matchAll(/<([\w ]*)>/g)].forEach(([, codes], i) =>
        map.set((parseInt(from, 16) + i).toString(16).padStart(4, "0"), String.fromCharCode(...codes.split(" ").filter(Boolean).map((c) => parseInt(c, 16)))),
      );
    return map;
  };
  const pages = [...objects.values()].filter((body) => /\/Type \/Page\n/.test(body));
  return pages.map((page) => {
    const fonts = new Map([...object(/\/Resources (\d+)/.exec(page)?.[1]).matchAll(/\/(F\d+) (\d+) 0 R/g)].map(([, name, id]) => [name, letters(object(id))]));
    return [...stream(object(/\/Contents (\d+)/.exec(page)?.[1])).matchAll(/\/(F\d+) [\d.]+ Tf\n\[(.*?)\] TJ/g)]
      .map(([, font, shown]) => [...shown.matchAll(/<(\w+)>/g)].flatMap(([, codes]) => codes.match(/.{4}/g) ?? []).map((code) => fonts.get(font)?.get(code) ?? "").join(""))
      .join("\n");
  });
}

/** Without line breaks and with ordinary spaces: a name broken into lines reads as one. */
export const flat = (text: string) => text.replaceAll("\u00a0", " ").replace(/\n/g, "");
