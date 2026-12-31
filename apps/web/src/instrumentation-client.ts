/**
 * Marks the page while the next one is on its way, for a moving cube in the menu bar. Next.js calls this when somebody
 * opens a page, and the header takes the mark off again.
 */
export function onRouterTransitionStart(url: string) {
  const isOther = new URL(url, location.href).pathname !== location.pathname;
  document.documentElement.toggleAttribute("data-going", isOther);
}
