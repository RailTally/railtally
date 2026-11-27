// Photos and files on an item (roadmap 1.25). Upload several at once (phones can take a
// picture straight from here), pick the primary photo, caption, remove. On an order the
// same box holds its receipts and invoices (tagged "invoice"). The server cleans
// every photo before storing it, so nothing here needs to worry about location data.

import {
  ActionIcon,
  Anchor,
  Badge,
  Button,
  FileButton,
  Group,
  Image,
  Menu,
  Modal,
  Paper,
  SimpleGrid,
  Stack,
  Text,
  TextInput,
  Title,
  UnstyledButton,
} from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { IconDots, IconFileTypePdf, IconPencil, IconPhotoPlus, IconStar, IconTrash } from '@tabler/icons-react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { ApiError, api, apiUpload, inCollection } from '../lib/api.ts';

export interface AttachmentLink {
  id: string;
  tag: string;
  caption: string | null;
  isPrimary: boolean;
  attachment: {
    id: string;
    mimeType: string;
    originalFilename: string | null;
    hasThumbnail: boolean;
    sizeBytes: number;
    widthPx: number | null;
    heightPx: number | null;
  };
}

export const fileUrl = (collectionId: string, attachmentId: string, thumb = false) =>
  inCollection(collectionId, `/attachments/${attachmentId}/file${thumb ? '?thumb=1' : ''}`);

const ACCEPT = 'image/jpeg,image/png,image/webp,image/heic,image/heif,.heic,.heif,application/pdf';

export function Attachments({
  collectionId,
  target,
  targetId,
  canEdit,
}: {
  collectionId: string;
  target: 'item' | 'order' | 'modification';
  targetId: string;
  canEdit: boolean;
}) {
  const queryClient = useQueryClient();
  const receipts = target === 'order';
  const key = [collectionId, 'attachments', target, targetId];
  const links = useQuery({
    queryKey: key,
    queryFn: async () =>
      (
        await api<{ items: AttachmentLink[] }>(
          inCollection(collectionId, `/attachments?target=${target}&targetId=${targetId}`),
        )
      ).items,
  });
  const [uploading, setUploading] = useState(0);
  const [viewing, setViewing] = useState<AttachmentLink | null>(null);
  const [captioning, setCaptioning] = useState<AttachmentLink | null>(null);
  const refresh = async () => {
    await queryClient.invalidateQueries({ queryKey: key });
    await queryClient.invalidateQueries({ queryKey: [collectionId, 'items'] });
  };

  const upload = async (files: File[]) => {
    setUploading(files.length);
    let failed = 0;
    for (const file of files) {
      const form = new FormData();
      form.set('file', file);
      form.set('target', target);
      form.set('targetId', targetId);
      if (receipts) form.set('tag', 'invoice');
      try {
        await apiUpload(inCollection(collectionId, '/attachments'), form);
      } catch (err) {
        failed++;
        notifications.show({
          color: 'red',
          title: file.name,
          message: err instanceof ApiError ? err.message : 'Upload failed.',
        });
      }
      setUploading((n) => n - 1);
    }
    await refresh();
    if (files.length - failed > 0) notifications.show({ message: `${files.length - failed} file(s) added` });
  };

  const patch = async (link: AttachmentLink, body: Record<string, unknown>) => {
    try {
      await api(inCollection(collectionId, `/attachment-links/${link.id}`), { method: 'PATCH', body });
      await refresh();
    } catch (err) {
      notifications.show({ color: 'red', message: err instanceof ApiError ? err.message : 'Failed' });
    }
  };
  const remove = async (link: AttachmentLink) => {
    try {
      await api(inCollection(collectionId, `/attachment-links/${link.id}`), { method: 'DELETE' });
      setViewing(null);
      await refresh();
    } catch (err) {
      notifications.show({ color: 'red', message: err instanceof ApiError ? err.message : 'Failed' });
    }
  };

  const all = links.data ?? [];
  const photos = all.filter((l) => l.attachment.mimeType.startsWith('image/'));
  const files = all.filter((l) => !l.attachment.mimeType.startsWith('image/'));

  return (
    <Paper withBorder p="md" radius="md">
      <Group justify="space-between" mb="xs">
        <Title order={5}>{receipts ? 'Receipts and invoices' : 'Photos and files'}</Title>
        {canEdit && (
          <FileButton onChange={(f) => f.length && upload(f)} accept={ACCEPT} multiple>
            {(props) => (
              <Button
                {...props}
                size="xs"
                variant="light"
                leftSection={<IconPhotoPlus size={14} />}
                loading={uploading > 0}
              >
                Add
              </Button>
            )}
          </FileButton>
        )}
      </Group>
      {links.data && all.length === 0 && (
        <Text size="sm" c="dimmed">
          {receipts
            ? 'No receipts yet. Add a photo or PDF of the receipt, invoice or order email.'
            : 'No photos yet. Photos are cleaned of location data when you add them.'}
        </Text>
      )}
      {photos.length > 0 && (
        <SimpleGrid cols={{ base: 3, sm: 4, md: 6 }} spacing="xs">
          {photos.map((l) => (
            <div key={l.id} style={{ position: 'relative' }}>
              <UnstyledButton onClick={() => setViewing(l)} aria-label={`Open ${l.caption ?? 'photo'}`} w="100%">
                <Image
                  src={fileUrl(collectionId, l.attachment.id, l.attachment.hasThumbnail)}
                  alt={l.caption ?? ''}
                  radius="sm"
                  h={110}
                  fit="cover"
                />
              </UnstyledButton>
              {l.isPrimary && (
                <Badge
                  size="xs"
                  color="brass"
                  style={{ position: 'absolute', top: 4, left: 4 }}
                  leftSection={<IconStar size={10} />}
                >
                  Main
                </Badge>
              )}
              {l.caption && (
                <Text size="xs" c="dimmed" lineClamp={1}>
                  {l.caption}
                </Text>
              )}
            </div>
          ))}
        </SimpleGrid>
      )}
      {files.length > 0 && (
        <Stack gap={4} mt="sm">
          {files.map((l) => (
            <Group key={l.id} justify="space-between" wrap="nowrap">
              <Anchor href={fileUrl(collectionId, l.attachment.id)} target="_blank" size="sm">
                <Group gap={6} wrap="nowrap">
                  <IconFileTypePdf size={16} />
                  {l.caption ?? l.attachment.originalFilename ?? 'File'}
                </Group>
              </Anchor>
              {canEdit && <LinkMenu link={l} onCaption={() => setCaptioning(l)} onRemove={() => remove(l)} />}
            </Group>
          ))}
        </Stack>
      )}

      {viewing && (
        <Modal
          opened
          onClose={() => setViewing(null)}
          size="xl"
          title={viewing.caption ?? viewing.attachment.originalFilename ?? 'Photo'}
        >
          <Stack>
            <Image
              src={fileUrl(collectionId, viewing.attachment.id)}
              alt={viewing.caption ?? ''}
              fit="contain"
              mah="70vh"
            />
            <Group justify="space-between">
              <Text size="xs" c="dimmed">
                {viewing.attachment.widthPx}×{viewing.attachment.heightPx} ·{' '}
                {Math.round(viewing.attachment.sizeBytes / 1024)} KB
              </Text>
              {canEdit && (
                <Group gap="xs">
                  {!viewing.isPrimary && (
                    <Button
                      size="xs"
                      variant="default"
                      leftSection={<IconStar size={14} />}
                      onClick={() => patch(viewing, { isPrimary: true }).then(() => setViewing(null))}
                    >
                      Make main photo
                    </Button>
                  )}
                  <Button
                    size="xs"
                    variant="default"
                    leftSection={<IconPencil size={14} />}
                    onClick={() => setCaptioning(viewing)}
                  >
                    Caption
                  </Button>
                  <Button
                    size="xs"
                    variant="default"
                    color="red"
                    leftSection={<IconTrash size={14} />}
                    onClick={() => remove(viewing)}
                  >
                    Remove
                  </Button>
                </Group>
              )}
            </Group>
          </Stack>
        </Modal>
      )}
      {captioning && (
        <CaptionModal
          link={captioning}
          onClose={() => setCaptioning(null)}
          onSave={async (caption) => {
            await patch(captioning, { caption });
            setCaptioning(null);
            setViewing(null);
          }}
        />
      )}
    </Paper>
  );
}

function LinkMenu({
  link,
  onCaption,
  onRemove,
}: {
  link: AttachmentLink;
  onCaption: () => void;
  onRemove: () => void;
}) {
  return (
    <Menu position="bottom-end">
      <Menu.Target>
        <ActionIcon
          variant="subtle"
          color="gray"
          size="sm"
          aria-label={`Actions for ${link.attachment.originalFilename ?? 'file'}`}
        >
          <IconDots size={14} />
        </ActionIcon>
      </Menu.Target>
      <Menu.Dropdown>
        <Menu.Item leftSection={<IconPencil size={14} />} onClick={onCaption}>
          Caption
        </Menu.Item>
        <Menu.Item color="red" leftSection={<IconTrash size={14} />} onClick={onRemove}>
          Remove
        </Menu.Item>
      </Menu.Dropdown>
    </Menu>
  );
}

function CaptionModal({
  link,
  onClose,
  onSave,
}: {
  link: AttachmentLink;
  onClose: () => void;
  onSave: (caption: string | null) => Promise<void>;
}) {
  const [text, setText] = useState(link.caption ?? '');
  return (
    <Modal opened onClose={onClose} title="Caption">
      <Stack>
        <TextInput
          value={text}
          onChange={(e) => setText(e.currentTarget.value)}
          placeholder="Left side, before weathering"
          data-autofocus
        />
        <Group justify="flex-end">
          <Button variant="default" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={() => onSave(text.trim() || null)}>Save</Button>
        </Group>
      </Stack>
    </Modal>
  );
}
