export const statusPath = 'api/semantic-workbench.status';

export interface WorkbenchStatus {
  ready: true;
}

export function isWorkbenchStatus(value: unknown): value is WorkbenchStatus {
  return typeof value === 'object' && value !== null && 'ready' in value && value.ready === true;
}
