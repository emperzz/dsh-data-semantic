import { parentPort, workerData } from 'node:worker_threads';
import { readBatchReport, scanGroup, type BatchReportInput } from './evaluation-host.ts';

parentPort!.postMessage(workerData.scans
  ? scanGroup(workerData.scans)
  : await readBatchReport(workerData as BatchReportInput, new URL(import.meta.url)));
