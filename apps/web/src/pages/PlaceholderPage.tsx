import { Text, Title } from '@mantine/core';

export function PlaceholderPage({ title }: { title: string }) {
  return (
    <>
      <Title order={2} mb="sm">
        {title}
      </Title>
      <Text c="dimmed">This screen is being built.</Text>
    </>
  );
}
