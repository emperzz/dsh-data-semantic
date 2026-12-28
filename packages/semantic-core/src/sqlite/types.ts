export type SQLiteSource = { kind: 'file' | 'directory'; path: string };
export type SQLiteDatabase = { id: string; path: string };
export type SQLiteDiscovery = { source: SQLiteSource | null; databases: SQLiteDatabase[]; warning?: string };

export type SQLiteColumn = {
  name: string;
  type: string;
  notNull: boolean;
  defaultValue: string | null;
  primaryKeyPosition: number;
  generated: 'virtual' | 'stored' | null;
};

export type SQLiteForeignKey = {
  id: number;
  table: string;
  onDelete: string;
  onUpdate: string;
  columns: { from: string; to: string | null }[];
};

export type SQLiteRelation = {
  name: string; kind: 'table' | 'view'; columns: SQLiteColumn[]; foreignKeys: SQLiteForeignKey[]; error?: string;
};
export type SQLiteMetadata = { relations: SQLiteRelation[] };
export type SQLiteValue = null | number | string |
  { type: 'integer' | 'real'; value: string } | { type: 'blob'; hex: string };
export type SQLiteResult = { columns: string[]; rows: SQLiteValue[][]; returned_rows: number } & (
  { truncated: false; truncation_reason?: never } |
  { truncated: true; truncation_reason: 'row_limit' | 'byte_limit' }
);

export const sqliteLimits = { sqlLength: 20_000, defaultRows: 100, maxRows: 500, resultBytes: 1024 * 1024 };
export const sqliteComparisonLimits = { timeoutMs: 30_000, maxRows: 1_000_000, resultBytes: 32 * 1024 * 1024 };

// A second bounded profile for evaluations with multi-million-row reference results.
// Neither profile changes interactive query limits.
export const largeComparisonLimits = { timeoutMs: 90_000, maxRows: 2_500_000, resultBytes: 96 * 1024 * 1024 };

export type SQLiteComparisonStage = 'prediction' | 'reference' | 'infrastructure';
export type SmallPrediction = { keys: string[]; width: number; elapsedMs: number };
export type SQLiteComparison = { equal: boolean; birdEqual?: boolean; smallPrediction?: SmallPrediction } | {
  kind: 'sql_error' | 'timeout' | 'resource_limit'; stage: SQLiteComparisonStage; message: string; birdEqual?: boolean;
};

export class SQLiteSourceError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export type SQLiteRead = { kind: 'metadata'; table?: string } | { kind: 'query'; sql: string; maxRows: number; scoring?: boolean } |
  { kind: 'compare'; prediction: string; reference: string; projectColumns?: boolean; largeResults?: boolean;
    captureSmall?: boolean; validated?: SmallPrediction };
export type SQLiteWorkerRequest = { path: string; snapshot: string; read: SQLiteRead };
export type SQLiteWorkerResult = { data: SQLiteMetadata | SQLiteResult | SQLiteComparison } |
  { error: { status: number; message: string } };
export type SQLiteWorkerMessage = SQLiteWorkerResult | { stage: SQLiteComparisonStage; birdEqual?: boolean };
