// What a page shows when the thing it opens can't be loaded (web design audit WD-5,
// 2026-12-12): a plain message read out to screen readers (role="alert"), the reason, and a
// Try again button that asks again without reloading the whole app. A network failure
// ("Failed to fetch") becomes "Could not reach RailTally."; any other error says the page broke.

import { Alert, Button, Stack, Text } from '@mantine/core';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ApiError } from '../lib/api.ts';

export function LoadError({ error, retry }: { error: unknown; retry?: () => unknown }) {
  const { t } = useTranslation('common');
  const [busy, setBusy] = useState(false);
  // A failed request or file load (fetch throws a TypeError) is the network; anything else is a
  // fault in the page itself, which shouldn't look like an outage (Antigravity P3).
  const reason =
    error instanceof ApiError
      ? error.message
      : error instanceof TypeError
        ? t('unreachable')
        : t('loadFailed.pageBroke');
  return (
    <Alert color="red" role="alert" title={t('loadFailed.title')} maw={560}>
      <Stack gap="sm" align="flex-start">
        <Text size="sm">{reason}</Text>
        {retry && (
          <Button
            size="xs"
            variant="default"
            loading={busy}
            onClick={async () => {
              setBusy(true);
              try {
                await retry();
              } finally {
                setBusy(false);
              }
            }}
          >
            {t('loadFailed.retry')}
          </Button>
        )}
      </Stack>
    </Alert>
  );
}
