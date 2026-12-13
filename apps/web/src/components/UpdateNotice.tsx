import { Anchor, Group, Tooltip, VisuallyHidden } from '@mantine/core';
import { IconArrowUpCircle } from '@tabler/icons-react';
import { useQuery } from '@tanstack/react-query';
import { useId } from 'react';
import { useTranslation } from 'react-i18next';
import { api } from '../lib/api.ts';

export interface UpdateStatus {
  enabled: boolean;
  current: string | null;
  latest: { version: string; url: string; kind: 'patch' | 'minor' } | null;
  checkedAt: number | null;
  checking: boolean;
}

/** What the server's update check last found (5.8b). Administrators only. */
export function useUpdateStatus(isAdmin: boolean) {
  return useQuery({
    queryKey: ['admin-update'],
    queryFn: () => api<UpdateStatus>('/api/admin/update'),
    enabled: isAdmin,
    staleTime: 60 * 60 * 1000,
    // The server checks in the background: look again soon while a check is under way, then
    // hourly, so an open tab hears about a release without a reload (Codex reviews 2026-12-10).
    refetchInterval: (query) => {
      const data = query.state.data;
      if (!data?.enabled) return false;
      if (data.checking) return 5_000;
      // No answer yet (a failed first check is retried by the server hours later): every few
      // minutes, so the retry's answer shows soon without fast polling all that time.
      return data.checkedAt === null ? 5 * 60 * 1000 : 60 * 60 * 1000;
    },
    retry: false,
  });
}

/** "0.7.0 is available", under the version in the sidebar, for administrators only. */
export function UpdateNotice({
  isAdmin,
  desktopApp,
  centered,
}: {
  isAdmin: boolean;
  /** The Windows app updates with the new installer, not a Docker tag (pre-beta review). */
  desktopApp?: boolean;
  centered?: boolean;
}) {
  const { t } = useTranslation('shell');
  const latest = useUpdateStatus(isAdmin).data?.latest;
  const hintId = useId();
  if (!isAdmin || !latest) return null;
  const minor = latest.version.split('.').slice(0, 2).join('.');
  const hint = desktopApp
    ? t('update.desktopHint', { version: latest.version })
    : latest.kind === 'patch'
      ? t('update.patchHint', { minor })
      : t('update.minorHint', { minor });
  return (
    // Keyboard users get the hint on focus too, and screen readers as the link's description.
    <Tooltip label={hint} multiline w={240} withArrow events={{ hover: true, focus: true, touch: true }}>
      <Group gap={4} wrap="nowrap" px="sm" pb={4} justify={centered ? 'center' : undefined}>
        <IconArrowUpCircle size={14} stroke={1.6} color="var(--mantine-color-anchor)" />
        <Anchor href={latest.url} target="_blank" rel="noopener noreferrer" size="xs" aria-describedby={hintId}>
          {t('update.available', { version: latest.version })}
        </Anchor>
        <VisuallyHidden id={hintId}>{hint}</VisuallyHidden>
      </Group>
    </Tooltip>
  );
}
