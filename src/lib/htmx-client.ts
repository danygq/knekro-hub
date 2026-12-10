import htmx from "htmx.org";

/**
 * Ensures `htmx.org` is initialized and attached to `window.htmx` once per page.
 * Imported only on HTMX-powered routes so `/` and `/streams` ship zero HTMX JS.
 */
export function initHtmx(): typeof htmx {
  if (typeof window !== "undefined" && !window.htmx) {
    window.htmx = htmx;
  }
  return htmx;
}

initHtmx();

export { htmx };
export default htmx;
