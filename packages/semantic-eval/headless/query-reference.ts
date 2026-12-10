import { createHmac } from 'node:crypto';

export function queryReference(key: string, callId: string) {
  return createHmac('sha256', key).update(callId).digest('hex');
}
