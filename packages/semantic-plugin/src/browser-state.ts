import { useState } from 'react';

export function readSelection(key: string): string {
  try { return sessionStorage.getItem(`semantic-workbench:${key}`) ?? ''; }
  catch { return ''; }
}

export function writeSelection(key: string, value: string): void {
  try { sessionStorage.setItem(`semantic-workbench:${key}`, value); }
  catch { /* Storage can be disabled by the browser. */ }
}

export function useSelection(key: string) {
  const [value, setValue] = useState(() => readSelection(key));
  return [value, (next: string) => { setValue(next); writeSelection(key, next); }] as const;
}
