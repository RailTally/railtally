// Under a long list: "Showing 51–69 of 69", how many rows a page shows, and the page buttons.
// The page size is remembered on this device for every list (the maintainer, 2026-12-12).

import { Group, Pagination, Select, Text } from '@mantine/core';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

export const PAGE_SIZES = [25, 50, 100, 200] as const;
const KEY = 'railtally.pageSize';
const DEFAULT = 50;

function savedSize(): number {
  try {
    const n = Number(localStorage.getItem(KEY));
    return (PAGE_SIZES as readonly number[]).includes(n) ? n : DEFAULT;
  } catch {
    return DEFAULT; // storage blocked: the default each time
  }
}

/** The list's page size (remembered) and a setter that also remembers it. */
export function usePageSize(): [number, (size: number) => void] {
  const [size, setSize] = useState(savedSize);
  const change = (next: number) => {
    setSize(next);
    try {
      localStorage.setItem(KEY, String(next));
    } catch {
      // storage blocked: kept for this visit only
    }
  };
  return [size, change];
}

/** The page to show: never past the last one (the list may have shrunk). */
export const clampPage = (page: number, total: number, size: number) =>
  Math.min(Math.max(1, page), Math.max(1, Math.ceil(total / size)));

export function ListPager({
  total,
  page,
  pageSize,
  onPage,
  onPageSize,
}: {
  total: number;
  page: number;
  pageSize: number;
  onPage: (page: number) => void;
  onPageSize: (size: number) => void;
}) {
  const { t } = useTranslation('common');
  if (total === 0) return null;
  const pages = Math.max(1, Math.ceil(total / pageSize));
  const from = (page - 1) * pageSize + 1;
  const to = Math.min(total, page * pageSize);
  return (
    <Group gap="sm" wrap="wrap">
      <Text size="sm" c="dimmed">
        {t('pager.showing', { from, to, total })}
      </Text>
      <Select
        size="xs"
        w={124}
        aria-label={t('pager.perPage')}
        data={PAGE_SIZES.map((n) => ({ value: String(n), label: t('pager.size', { count: n }) }))}
        value={String(pageSize)}
        onChange={(v) => {
          if (!v) return;
          onPageSize(Number(v));
          onPage(1);
        }}
        allowDeselect={false}
        comboboxProps={{ withinPortal: true }}
      />
      {pages > 1 && <Pagination total={pages} value={page} onChange={onPage} size="sm" />}
    </Group>
  );
}
