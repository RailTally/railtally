// Service log shapes and helpers (data-model §5 `service_jobs`, `service_records`). The server
// works out what is due; the screens only show it.

import type { QueryClient } from '@tanstack/react-query';
import i18n from '../i18n/index.ts';
import { fuzzyDateLabel } from './items.ts';
import type { Category } from './queries.ts';

export type ServiceTiming = 'overdue' | 'soon' | 'later';
export type Performer = 'self' | 'member' | 'third_party';

export interface ServiceJob {
  id: string;
  version: number;
  name: string;
  intervalMonths: number;
  category: Category;
  tagId: string | null;
  excludeTagId: string | null;
  startsOn: string;
  notes: string | null;
  itemCount: number;
  overdue: number;
  soon: number;
}

export interface ServiceDueRow {
  itemId: string;
  jobId: string;
  jobName: string;
  intervalMonths: number;
  lastDoneOn: string | null;
  dueOn: string;
  timing: ServiceTiming;
  daysUntil: number;
  displayName: string | null;
  roadName: string | null;
  roadNumber: string | null;
}

export interface ServiceOverview {
  today: string;
  jobs: ServiceJob[];
  due: ServiceDueRow[];
}

export interface ServiceRecord {
  id: string;
  version: number;
  itemId: string;
  jobId: string | null;
  label: string;
  doneOn: string;
  performedBy: Performer;
  performedByName: string | null;
  note: string | null;
  costMinor: number | null;
  costCurrency: string | null;
}

export interface ItemServiceJob {
  jobId: string;
  jobName: string;
  intervalMonths: number;
  skipped: boolean;
  lastDoneOn: string | null;
  dueOn: string;
  timing: ServiceTiming;
  daysUntil: number;
}

export interface ItemServiceView {
  today: string;
  jobs: ItemServiceJob[];
  records: ServiceRecord[];
}

export const TIMING_COLORS: Record<ServiceTiming, string> = { overdue: 'red', soon: 'orange', later: 'gray' };

export const serviceKey = (collectionId: string) => [collectionId, 'service'];
export const itemServiceKey = (collectionId: string, itemId: string) => [collectionId, 'item', itemId, 'service'];

/** Everything that shows service data is read again (a record moves the due dates on every list). */
export function refreshService(queryClient: QueryClient, collectionId: string) {
  return Promise.all([
    queryClient.invalidateQueries({ queryKey: serviceKey(collectionId) }),
    queryClient.invalidateQueries({ queryKey: [collectionId, 'item'] }),
  ]);
}

export const serviceDate = (ymd: string): string => fuzzyDateLabel(ymd, 'day') ?? ymd;

/** "3 days overdue", "Due today", "In 12 days". */
export function dueText(daysUntil: number): string {
  if (daysUntil < 0) return i18n.t('service:due.overdueBy', { count: -daysUntil });
  if (daysUntil === 0) return i18n.t('service:due.today');
  return i18n.t('service:due.inDays', { count: daysUntil });
}
