export const defaultMaintenancePercent = 70;

export function validMaintenancePercent(value: unknown): value is number {
  return Number.isInteger(value) && typeof value === 'number' && value >= 0 && value <= 100;
}

export function maintenanceCount(total: number, percent: number) {
  return Math.round(total * percent / 100);
}
