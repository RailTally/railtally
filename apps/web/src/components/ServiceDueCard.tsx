// Home page card (service log SV3): the models whose service is overdue or due soon, soonest
// first. Shows nothing until there is something to do, so a collection without jobs is unchanged.

import { Anchor, Badge, Group, Paper, Stack, Text, Title } from '@mantine/core';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { api, inCollection } from '../lib/api.ts';
import { dueText, type ServiceOverview, serviceKey, TIMING_COLORS } from '../lib/service.ts';

const SHOWN = 5;

export function ServiceDueCard({ collectionId }: { collectionId: string }) {
  const { t } = useTranslation('service');
  const service = useQuery({
    queryKey: serviceKey(collectionId),
    queryFn: () => api<ServiceOverview>(inCollection(collectionId, '/service')),
  });
  const due = service.data?.due ?? [];
  if (due.length === 0) return null;
  const overdue = due.filter((d) => d.timing === 'overdue').length;
  return (
    <Paper withBorder p="md" radius="md">
      <Group justify="space-between" mb="xs">
        <div>
          <Title order={5}>{t('home.title')}</Title>
          <Text size="xs" fw={600}>
            {overdue > 0 && (
              <Text span inherit c="red">
                {t('due.overdue', { count: overdue })}
              </Text>
            )}
            {overdue > 0 && due.length > overdue && (
              <Text span inherit c="dimmed">
                {' · '}
              </Text>
            )}
            {due.length > overdue && (
              <Text span inherit c="orange">
                {t('due.soon', { count: due.length - overdue })}
              </Text>
            )}
          </Text>
        </div>
        <Anchor component={Link} to={`/c/${collectionId}/service`} size="sm">
          {t('home.all')}
        </Anchor>
      </Group>
      <Stack gap={8}>
        {due.slice(0, SHOWN).map((d) => (
          <Group key={`${d.itemId}-${d.jobId}`} justify="space-between" wrap="nowrap" align="flex-start">
            <div style={{ minWidth: 0 }}>
              <Anchor component={Link} to={`/c/${collectionId}/items/${d.itemId}`} size="sm" fw={500} lineClamp={1}>
                {d.displayName ?? [d.roadName, d.roadNumber].filter(Boolean).join(' ')}
              </Anchor>
              <Text size="xs" c="dimmed" lineClamp={1}>
                {d.jobName}
              </Text>
            </div>
            <Badge variant="light" color={TIMING_COLORS[d.timing]} style={{ flexShrink: 0 }}>
              {dueText(d.daysUntil)}
            </Badge>
          </Group>
        ))}
        {due.length > SHOWN && (
          <Text size="xs" c="dimmed">
            {t('home.more', { count: due.length - SHOWN })}
          </Text>
        )}
      </Stack>
    </Paper>
  );
}
