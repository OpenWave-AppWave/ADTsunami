type Block = { list: boolean; lines: string[] };

/** The paragraphs and lists ("- ") of an answer, in order. An empty line ends a paragraph, but not a list. */
export function answerBlocks(text: string): Block[] {
  const blocks: Block[] = [];
  let ended = false;
  for (const line of text.split("\n")) {
    const words = line.trim();
    if (!words) {
      ended = true;
      continue;
    }
    const list = words.startsWith("- ");
    let block = blocks.at(-1);
    if (block?.list !== list || (ended && !list)) blocks.push((block = { list, lines: [] }));
    block.lines.push(list ? words.slice(2).trim() : words);
    ended = false;
  }
  return blocks;
}

/** What the AI wrote, as plain text on purpose: an address, a tag or a picture in it stays the characters it is. */
export function AnswerText({ text }: { text: string }) {
  return (
    <div className="grid gap-3 text-sm leading-[1.375rem] [overflow-wrap:anywhere]">
      {answerBlocks(text).map(({ list, lines }, i) =>
        list ? (
          <ul key={i} className="grid list-disc gap-1.5 pl-5 marker:text-muted-foreground">
            {lines.map((line, n) => (
              <li key={n}>{line}</li>
            ))}
          </ul>
        ) : (
          <p key={i} className="whitespace-pre-line">
            {lines.join("\n")}
          </p>
        ),
      )}
    </div>
  );
}
