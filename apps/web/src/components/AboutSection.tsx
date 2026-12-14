// Settings → About (decided 2026-11-29): version, licence, credits and the support links
// (Ko-fi; GitHub Sponsors joins once the RailTally organization's Sponsors profile is approved:
// add a button for https://github.com/sponsors/RailTally with IconHeart and `about.sponsors`).
// Quiet on purpose: no pop-ups or reminders anywhere else.

import { Anchor, Button, CopyButton, Group, Paper, Stack, Text, Textarea, Title } from '@mantine/core';
import { IconBug, IconCheck, IconCoffee, IconCopy, IconMail } from '@tabler/icons-react';
import { useQuery } from '@tanstack/react-query';
import { Trans, useTranslation } from 'react-i18next';
import { api } from '../lib/api.ts';
import { useAuthStatus } from '../lib/auth.ts';

const KOFI_URL = 'https://ko-fi.com/railtally';
const SOURCE_URL = 'https://github.com/RailTally/railtally';
const LICENSE_URL = 'https://www.gnu.org/licenses/agpl-3.0.html';
const BUG_URL = 'https://github.com/RailTally/railtally/issues/new?template=bug_report.yml';
/** For people without a GitHub account (the maintainer, 2026-12-13). The Windows app opens only this address. */
const REPORT_EMAIL = 'info@railtally.com';

/** An email to RailTally with the questions and the setup details filled in; the person sends it. */
export function reportEmailUrl(subject: string, body: string): string {
  return `mailto:${REPORT_EMAIL}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
}
/** Written into dist by the build (vite.config.ts), so it matches this version's bundle. */
const NOTICES_URL = '/third-party-notices.txt';

export function AboutSection() {
  const { t } = useTranslation('settings');
  const version = useQuery({
    queryKey: ['version'],
    queryFn: () => api<{ version: string }>('/api/version'),
    staleTime: Number.POSITIVE_INFINITY,
  }).data?.version;
  const desktopApp = Boolean(useAuthStatus().data?.desktopApp);
  const link = (href: string) => <Anchor href={href} target="_blank" rel="noopener noreferrer" />;
  // What a bug report needs to know about the setup (pre-beta review 2026-12-10): never
  // anything from the collection, the account or the server's address.
  const details = [
    t('about.details.version', { version: version ?? '?' }),
    t('about.details.runsAs', { how: desktopApp ? t('about.details.windowsApp') : t('about.details.server') }),
    t('about.details.browser', { agent: navigator.userAgent }),
    t('about.details.screen', {
      width: window.screen.width,
      height: window.screen.height,
      installed: window.matchMedia?.('(display-mode: standalone)').matches ? t('about.details.installed') : '',
    }),
    t('about.details.language', { language: navigator.language }),
  ].join('\n');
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
              components={{ license: link(LICENSE_URL), source: link(SOURCE_URL), notices: link(NOTICES_URL) }}
            />
          </Text>
          <Text size="sm" c="dimmed">
            <Trans t={t} i18nKey="about.credits" components={{ wikidata: link('https://www.wikidata.org') }} />
          </Text>
        </Stack>
      </Paper>
      <Paper withBorder p="md" radius="md">
        <Stack gap="xs">
          <Title order={4}>{t('about.reportTitle')}</Title>
          <Text size="sm" c="dimmed">
            {t('about.reportText')}
          </Text>
          <Group gap="sm" mt={4}>
            <Button
              component="a"
              href={BUG_URL}
              target="_blank"
              rel="noopener noreferrer"
              variant="light"
              leftSection={<IconBug size={16} />}
            >
              {t('about.reportOpen')}
            </Button>
            {/* No target: a mailto opened in a new tab leaves an empty tab behind in some browsers. */}
            <Button
              component="a"
              href={reportEmailUrl(t('about.emailSubject'), `${t('about.emailBody')}\n\n${details}`)}
              variant="light"
              leftSection={<IconMail size={16} />}
            >
              {t('about.reportEmail')}
            </Button>
            {/* Browsers allow copying only on a secure address (https or this computer). */}
            {window.isSecureContext && navigator.clipboard && (
              <CopyButton value={details}>
                {({ copied, copy }) => (
                  <Button
                    variant="default"
                    onClick={copy}
                    leftSection={copied ? <IconCheck size={16} /> : <IconCopy size={16} />}
                  >
                    {copied ? t('about.reportCopied') : t('about.reportCopy')}
                  </Button>
                )}
              </CopyButton>
            )}
          </Group>
          {/* Also readable and selectable by hand: over plain http, or when copying is refused. */}
          <Textarea
            label={t('about.reportDetails')}
            value={details}
            readOnly
            autosize
            minRows={3}
            onFocus={(e) => e.currentTarget.select()}
            styles={{ input: { fontFamily: 'var(--mantine-font-family-monospace)', fontSize: 12 } }}
          />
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
