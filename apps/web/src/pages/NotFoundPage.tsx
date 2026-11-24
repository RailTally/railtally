import { Anchor, Center, Stack, Text, Title } from '@mantine/core';

export function NotFoundPage({ message }: { message?: string }) {
  return (
    <Center mih="50vh">
      <Stack align="center" gap="xs">
        <Title order={2}>Not found</Title>
        <Text c="dimmed">{message ?? "That page doesn't exist."}</Text>
        <Anchor href="/">Go to your collection</Anchor>
      </Stack>
    </Center>
  );
}
