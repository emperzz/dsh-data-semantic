import { injectStyle, workbenchStyleAttribute } from './style.ts';
import workbenchStyles from './workbench.css';

/** Injects the shared workbench stylesheet used by every client entry. */
export function injectWorkbenchStyles(): () => void {
  return injectStyle(workbenchStyleAttribute, workbenchStyles);
}
