import { injectStyle, workbenchStyleAttribute } from './style.ts';
import workbenchStyles from './workbench.css';
import workbenchTokens from './workbench-tokens.css';

/** Marks the workbench token stylesheet in the document. */
export const workbenchTokenStyleAttribute = 'data-semantic-workbench-token-style';

/**
 * Injects the shared workbench stylesheet used by every client entry.
 * @returns A disposer that removes the injected node.
 */
export function injectWorkbenchStyles(): () => void {
  return injectStyle(workbenchStyleAttribute, workbenchStyles);
}

/**
 * Injects the workbench token stylesheet. It carries no class rules, only the
 * custom properties that the workbench elements consume.
 * @returns A disposer that removes the injected node.
 */
export function injectWorkbenchTokens(): () => void {
  return injectStyle(workbenchTokenStyleAttribute, workbenchTokens);
}
