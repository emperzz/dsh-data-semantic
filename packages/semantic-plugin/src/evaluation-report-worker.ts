import { parentPort, workerData } from 'node:worker_threads';
import { readBatchReport, type BatchReportInput } from './evaluation-host.ts';

parentPort!.postMessage(readBatchReport(workerData as BatchReportInput));
