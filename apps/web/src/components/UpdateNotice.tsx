import { Anchor, Group, Text, Tooltip } from '@mantine/core';
import { IconArrowUpCircle } from '@tabler/icons-react';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { api } from '../lib/api.ts';

export interface UpdateStatus {
  enabled: boolean;
  current: string | null;
  latest: { version: string; url: string; kind: 'patch' | 'minor' } | null;
  checkedAt: number | null;
}

/** What the server's update check last found (5.8b). Administrators only. */
export function useUpdateStatus(isAdmin: boolean) {
  return useQuery({
    queryKey: ['admin-update'],
    queryFn: () => api<UpdateStatus>('/api/admin/update'),
    enabled: isAdmin,
    staleTime: 60 * 60 * 1000,
    retry: false,
  });
}

/** "0.7.0 is available", under the version in the sidebar, for administrators only. */
export function UpdateNotice({ isAdmin, centered }: { isAdmin: boolean; centered?: boolean }) {
  const { t } = useTranslation('shell');
  const latest = useUpdateStatus(isAdmin).data?.latest;
  if (!isAdmin || !latest) return null;
  const minor = latest.version.split('.').slice(0, 2).join('.');
  return (
    <Tooltip
      label={latest.kind === 'patch' ? t('update.patchHint', { minor }) : t('update.minorHint', { minor })}
      multiline
      w={240}
      withArrow
    >
      <Anchor href={latest.url} target="_blank" rel="noopener noreferrer" size="xs" px="sm">
        <Group gap={4} wrap="nowrap" justify={centered ? 'center' : undefined}>
          <IconArrowUpCircle size={14} stroke={1.6} />
          <Text span size="xs" inherit>
            {t('update.available', { version: latest.version })}
          </Text>
        </Group>
      </Anchor>
    </Tooltip>
  );
}
