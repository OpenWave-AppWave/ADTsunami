import type { ReactNode } from "react";

const URL_START = /\bhttps?:\/\/[^\s<>"]+/gi;
const TRAILING = /[.,;:!?'"\]}>]$/;

/** The address without punctuation that ends the sentence around it; a closing bracket stays when the address opened it. */
function trim(candidate: string) {
  let url = candidate;
  for (;;) {
    if (TRAILING.test(url)) url = url.slice(0, -1);
    else if (url.endsWith(")") && url.split("(").length < url.split(")").length) url = url.slice(0, -1);
    else return url;
  }
}

/**
 * Plain text with its http(s) addresses as links that open in a new tab (notes, contact notes). Built as React nodes,
 * never as HTML, so the text cannot inject markup; `newTab` is the visually hidden hint for screen readers.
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
      <a key={match.index} href={href} target="_blank" rel="noopener noreferrer nofollow" className="font-medium underline underline-offset-2">
        {url}
        <span className="sr-only"> ({newTab})</span>
      </a>,
    );
    last = match.index + url.length;
  }
  if (last < text.length) nodes.push(text.slice(last));
  return nodes;
}
