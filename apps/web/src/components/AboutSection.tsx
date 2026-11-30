// Settings → About (decided 2026-11-29): version, licence, credits and the support links
// (GitHub Sponsors and Ko-fi). Quiet on purpose: no pop-ups or reminders anywhere else.

import { Anchor, Button, Group, Paper, Stack, Text, Title } from '@mantine/core';
import { IconCoffee, IconHeart } from '@tabler/icons-react';
import { useQuery } from '@tanstack/react-query';
import { Trans, useTranslation } from 'react-i18next';
import { api } from '../lib/api.ts';

const SPONSORS_URL = 'https://github.com/sponsors/RailTally';
const KOFI_URL = 'https://ko-fi.com/railtally';
const SOURCE_URL = 'https://github.com/RailTally/railtally';
const LICENSE_URL = 'https://www.gnu.org/licenses/agpl-3.0.html';

export function AboutSection() {
  const { t } = useTranslation('settings');
  const version = useQuery({
    queryKey: ['version'],
    queryFn: () => api<{ version: string }>('/api/version'),
    staleTime: Number.POSITIVE_INFINITY,
  }).data?.version;
  const link = (href: string) => <Anchor href={href} target="_blank" rel="noopener noreferrer" />;
  return (
    <>
      <Paper withBorder p="md" radius="md">
        <Stack gap="xs">
          <Title order={4}>{t('about.title')}</Title>
          <Text size="sm">{version ? t('about.version', { version }) : ' '}</Text>
          <Text size="sm" c="dimmed">
            <Trans
              t={t}
              i18nKey="about.license"
              components={{ license: link(LICENSE_URL), source: link(SOURCE_URL) }}
            />
          </Text>
          <Text size="sm" c="dimmed">
            <Trans t={t} i18nKey="about.credits" components={{ wikidata: link('https://www.wikidata.org') }} />
          </Text>
        </Stack>
      </Paper>
      <Paper withBorder p="md" radius="md">
        <Stack gap="xs">
          <Title order={4}>{t('about.supportTitle')}</Title>
          <Text size="sm" c="dimmed">
            {t('about.supportText')}
          </Text>
          <Group gap="sm" mt={4}>
            <Button
              component="a"
              href={SPONSORS_URL}
              target="_blank"
              rel="noopener noreferrer"
              variant="light"
              leftSection={<IconHeart size={16} />}
            >
              {t('about.sponsors')}
            </Button>
            <Button
              component="a"
              href={KOFI_URL}
              target="_blank"
              rel="noopener noreferrer"
              variant="light"
              leftSection={<IconCoffee size={16} />}
            >
              {t('about.kofi')}
            </Button>
          </Group>
        </Stack>
      </Paper>
    </>
  );
}
