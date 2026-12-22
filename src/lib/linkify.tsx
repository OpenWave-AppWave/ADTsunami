import type { ReactNode } from "react";
import { LinkChip } from "@/components/link-chip";

const URL_START = /\bhttps?:\/\/[^\s<>"]+/gi;
const TRAILING = ".,;:!?'\"]}>";

/** The address without punctuation that ends the sentence around it; a closing bracket stays when the address opened it. */
function trim(candidate: string) {
  let end = candidate.length;
  // Counted once: a long run of brackets must not be read again for each of them.
  let unopened = candidate.split(")").length - candidate.split("(").length;
  for (; end > 0; end--) {
    const last = candidate[end - 1];
    if (last === ")" && unopened > 0) unopened--;
    else if (!TRAILING.includes(last)) break;
  }
  return candidate.slice(0, end);
}

/**
 * Plain text with its http(s) addresses as link chips that open in a new tab (notes, contact notes). Built as React
 * nodes, never as HTML, so the text cannot inject markup; `newTab` is the visually hidden hint for screen readers.
 */
export function linkify(text: string, newTab: string): ReactNode[] {
  const nodes: ReactNode[] = [];
  let last = 0;
  for (const match of text.matchAll(URL_START)) {
    const url = trim(match[0]);
    let href: string;
    try {
      href = new URL(url).href;
    } catch {
      continue;
    }
    if (match.index > last) nodes.push(text.slice(last, match.index));
    nodes.push(
      <LinkChip key={match.index} href={href} newTab={newTab}>
        {url}
      </LinkChip>,
    );
    last = match.index + url.length;
  }
  if (last < text.length) nodes.push(text.slice(last));
  return nodes;
}
