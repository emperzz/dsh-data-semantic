/** Marks the shared workbench stylesheet in the document. */
export const workbenchStyleAttribute = 'data-semantic-workbench-style';

/**
 * Injects a stylesheet at most once per document.
 *
 * The marker attribute lets the plugin panel and the full-page workbench share
 * one stylesheet even when both client entries end up on the same page.
 * @param attribute - Marker attribute that identifies the stylesheet.
 * @param css - Stylesheet text.
 * @returns A disposer that removes the node only when this call created it.
 */
export function injectStyle(attribute: string, css: string): () => void {
  if (document.querySelector(`style[${attribute}]`)) return () => {};
  const style = document.createElement('style');
  style.setAttribute(attribute, '');
  style.textContent = css;
  document.head.append(style);
  return () => style.remove();
}
