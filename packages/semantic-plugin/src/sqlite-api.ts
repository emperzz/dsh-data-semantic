export const sqlitePath = 'api/semantic-workbench.sqlite';

export type MaintenanceSummary = {
  percent: number;
  exposed: number;
  locked: boolean;
  totals?: Record<string, number>;
  warning?: string;
};
