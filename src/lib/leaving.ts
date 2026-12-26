/** Where a click on a link would take the member away from this page: its address inside the app; null when the page stays (another tab, a file, a place on the same page) or the browser asks itself (another site). */
export function leavesTo(link: Pick<HTMLAnchorElement, "href" | "target" | "download">, event: Pick<MouseEvent, "button" | "metaKey" | "ctrlKey" | "shiftKey" | "altKey">, here: string): string | null {
  if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return null;
  if ((link.target && link.target !== "_self") || link.download || !link.href) return null;
  const [to, from] = [new URL(link.href), new URL(here)];
  if (to.origin !== from.origin || to.pathname.startsWith("/api/") || to.pathname + to.search === from.pathname + from.search) return null;
  return to.pathname + to.search + to.hash;
}
