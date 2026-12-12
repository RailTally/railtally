// Mantine's Loader with a name screen readers can read ("Loading…", role="status"), so a
// page that is still loading isn't silence (web design audit WD-5, 2026-12-12). Use it in
// place of a bare <Loader />; a spinner inside a busy button needs neither.

import { Loader, type LoaderProps } from '@mantine/core';
import { useTranslation } from 'react-i18next';

export function Loading(props: LoaderProps) {
  const { t } = useTranslation('common');
  return <Loader role="status" aria-label={t('loading')} {...props} />;
}
