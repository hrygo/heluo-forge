import type { MailPriority } from './types.ts';

export type MailPriorityFilter = '' | 'P0' | 'P1' | 'P2' | 'P0,P1';

export const PRIORITY_LABEL: Readonly<Record<MailPriority, string>> = {
  P0: '紧急',
  P1: '重要',
  P2: '普通',
};

export const PRIORITY_FILTER_LABEL: Readonly<Record<Exclude<MailPriorityFilter, ''>, string>> = {
  P0: '紧急',
  'P0,P1': '重要及以上',
  P1: '重要',
  P2: '普通',
};

export function formatPriorityLabel(priority?: string | null): string {
  if (priority === 'P0') return PRIORITY_LABEL.P0;
  if (priority === 'P1') return PRIORITY_LABEL.P1;
  if (priority === 'P2') return PRIORITY_LABEL.P2;
  return '';
}

export function isImportantPriority(priority?: string | null): priority is 'P0' | 'P1' {
  return priority === 'P0' || priority === 'P1';
}
