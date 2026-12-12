// The phone setup page (desktop app's "Serve to my network", roadmap 5.2, data-model §13
// 2026-12-10): what the QR code in Settings opens, on the computer's plain setup port. The phone
// downloads RailTally's certificate, trusts it once, then moves to the secure (HTTPS) address,
// where the camera, installing RailTally and the offline copy for shows work. Shown signed in or
// not; opened on the secure address, it says the phone is ready.

import { Alert, Anchor, Button, Center, List, Paper, SegmentedControl, Stack, Text, Title } from '@mantine/core';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Loading } from '../components/Loading.tsx';
import { LogoMark } from '../components/Logo.tsx';
import { api } from '../lib/api.ts';
import { usePageTitle } from '../lib/page-title.ts';

interface PhoneSetupInfo {
  /** RailTally on this computer's secure port, at the address this phone used. */
  secureUrl: string | null;
  /** This page was opened over HTTPS: the phone trusts the certificate. */
  secure: boolean;
  certificateName: string | null;
  /** This phone came over Tailscale and the computer serves its Tailscale name: no setup needed. */
  tailscaleUrl: string | null;
}

/** Where the certificate downloads from (apps/server/src/routes/network.ts). */
const CERTIFICATE_PATH = '/network/railtally-home-network.crt';
const GUIDE = 'https://railtally.com/guide/start/install#phones-and-other-computers';

type Device = 'ios' | 'android' | 'computer';
const STEPS: Record<Device, string[]> = {
  ios: ['ios1', 'ios2', 'iosCheck', 'ios3', 'ios4'],
  android: ['android1', 'android2', 'androidCheck', 'android3'],
  computer: ['computerCheck', 'computer1', 'computer2'],
};

function guessDevice(): Device {
  const ua = navigator.userAgent;
  // iPads ask for the desktop site and say "Macintosh", but have a touch screen.
  if (/iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1)) return 'ios';
  if (/Android/.test(ua)) return 'android';
  return 'computer';
}

export function PhoneSetupPage() {
  const { t } = useTranslation('settings');
  usePageTitle(t('phoneSetup.title'));
  const [device, setDevice] = useState<Device>(guessDevice);
  const q = useQuery({
    queryKey: ['phone-setup'],
    queryFn: () => api<PhoneSetupInfo>('/api/network/phone-setup'),
    retry: false,
  });

  let content: React.ReactNode;
  if (q.isPending) {
    content = (
      <Center>
        <Loading />
      </Center>
    );
  } else if (!q.data) {
    content = <Alert color="yellow">{t('phoneSetup.unavailable')}</Alert>;
  } else if (q.data.secure) {
    content = (
      <Stack>
        <Alert color="green" title={t('phoneSetup.readyTitle')}>
          {t('phoneSetup.ready')}
        </Alert>
        <Button component="a" href="/" size="lg">
          {t('phoneSetup.openApp')}
        </Button>
        <Text size="sm">{t('phoneSetup.homeScreen')}</Text>
      </Stack>
    );
  } else {
    const info = q.data;
    content = (
      <Stack gap="lg">
        {info.tailscaleUrl && (
          <Alert color="green" title={t('phoneSetup.tailscaleTitle')}>
            <Stack gap="xs">
              <Text size="sm">{t('phoneSetup.tailscale')}</Text>
              <Button component="a" href={info.tailscaleUrl}>
                {t('phoneSetup.openTailscale')}
              </Button>
            </Stack>
          </Alert>
        )}
        <Text>{t('phoneSetup.intro')}</Text>
        <Stack gap="xs">
          <Title order={4}>{t('phoneSetup.step1')}</Title>
          <Button component="a" href={CERTIFICATE_PATH} variant="light">
            {t('phoneSetup.download')}
          </Button>
          {info.certificateName && (
            <Text size="sm" c="dimmed">
              {t('phoneSetup.certificateName', { name: info.certificateName })}
            </Text>
          )}
        </Stack>
        <Stack gap="xs">
          <Title order={4}>{t('phoneSetup.step2')}</Title>
          <SegmentedControl
            aria-label={t('phoneSetup.deviceLabel')}
            value={device}
            onChange={(v) => setDevice(v as Device)}
            data={[
              { value: 'ios', label: t('phoneSetup.ios') },
              { value: 'android', label: t('phoneSetup.android') },
              { value: 'computer', label: t('phoneSetup.computer') },
            ]}
          />
          <List type="ordered" spacing="xs" size="sm">
            {STEPS[device].map((key) => (
              <List.Item key={key}>{t(`phoneSetup.${key}` as 'phoneSetup.ios1')}</List.Item>
            ))}
          </List>
        </Stack>
        <Stack gap="xs">
          <Title order={4}>{t('phoneSetup.step3')}</Title>
          {info.secureUrl ? (
            <>
              <Button component="a" href={info.secureUrl} size="lg">
                {t('phoneSetup.openSecure')}
              </Button>
              <Text size="sm" c="dimmed">
                {t('phoneSetup.warning')}
              </Text>
            </>
          ) : (
            <Alert color="yellow">{t('phoneSetup.noSecurePort')}</Alert>
          )}
        </Stack>
        <Text size="sm">{t('phoneSetup.homeScreen')}</Text>
        <Anchor href={GUIDE} target="_blank" size="sm">
          {t('phoneSetup.guide')}
        </Anchor>
      </Stack>
    );
  }

  return (
    <Center mih="100vh" p="md">
      <Paper withBorder p="lg" radius="md" maw={560} w="100%">
        <Stack>
          <Center>
            <LogoMark size={48} />
          </Center>
          <Title order={2} ta="center">
            {t('phoneSetup.title')}
          </Title>
          {content}
        </Stack>
      </Paper>
    </Center>
  );
}
