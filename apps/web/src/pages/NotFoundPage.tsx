import { Anchor, Center, Stack, Text, Title } from '@mantine/core';
import { useTranslation } from 'react-i18next';

export function NotFoundPage({ message }: { message?: string }) {
  const { t } = useTranslation();
  return (
    <Center mih="50vh">
      <Stack align="center" gap="xs">
        <Title order={2}>{t('notFound.title')}</Title>
        <Text c="dimmed">{message ?? t('notFound.page')}</Text>
        <Anchor href="/">{t('notFound.goHome')}</Anchor>
      </Stack>
    </Center>
  );
}
