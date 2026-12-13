// Photos and files on an item (roadmap 1.25). Upload several at once (phones can take a
// picture straight from here), pick the primary photo, caption, remove. On an order the
// same box holds its receipts and invoices (tagged "invoice"). The server cleans
// every photo before storing it, so nothing here needs to worry about location data.

import {
  ActionIcon,
  Anchor,
  Badge,
  Button,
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
import { useTranslation } from 'react-i18next';
import { ApiError, api, apiUpload, inCollection } from '../lib/api.ts';
import { formatBytes } from '../lib/offline.ts';
import { ConfirmModal } from './ConfirmModal.tsx';
import { FileButton } from './FileButton.tsx';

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

/**
 * `c=2`: the address changed when files stopped being cached for a year (2026-12-09), so a copy a
 * browser kept under the old rule is never used again; every viewing now asks the server.
 */
export const fileUrl = (collectionId: string, attachmentId: string, thumb = false) =>
  inCollection(collectionId, `/attachments/${attachmentId}/file?c=2${thumb ? '&thumb=1' : ''}`);

const ACCEPT = 'image/jpeg,image/png,image/webp,image/heic,image/heif,.heic,.heif,application/pdf';

export function Attachments({
  collectionId,
  target,
  targetId,
  canEdit,
  title,
  bare = false,
}: {
  collectionId: string;
  target: 'item' | 'order' | 'modification';
  targetId: string;
  canEdit: boolean;
  /** Heading instead of "Photos" / "Receipts". */
  title?: string;
  /** No border of its own, for a box inside another section (modification photos). */
  bare?: boolean;
}) {
  const { t } = useTranslation(['items', 'common']);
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
  const [removing, setRemoving] = useState<AttachmentLink | null>(null);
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
          message: err instanceof ApiError ? err.message : t('files.uploadFailed'),
        });
      }
      setUploading((n) => n - 1);
    }
    await refresh();
    if (files.length - failed > 0) notifications.show({ message: t('files.added', { count: files.length - failed }) });
  };

  const patch = async (link: AttachmentLink, body: Record<string, unknown>) => {
    try {
      await api(inCollection(collectionId, `/attachment-links/${link.id}`), { method: 'PATCH', body });
      await refresh();
    } catch (err) {
      notifications.show({ color: 'red', message: err instanceof ApiError ? err.message : t('files.failed') });
    }
  };
  const remove = async (link: AttachmentLink) => {
    try {
      await api(inCollection(collectionId, `/attachment-links/${link.id}`), { method: 'DELETE' });
      setViewing(null);
      await refresh();
    } catch (err) {
      notifications.show({ color: 'red', message: err instanceof ApiError ? err.message : t('files.failed') });
    }
  };

  const all = links.data ?? [];
  const photos = all.filter((l) => l.attachment.mimeType.startsWith('image/'));
  const files = all.filter((l) => !l.attachment.mimeType.startsWith('image/'));

  const heading = title ?? (receipts ? t('files.receipts') : t('files.photos'));
  return (
    <Paper withBorder={!bare} p={bare ? 0 : 'md'} radius="md">
      <ConfirmModal
        opened={!!removing}
        title={t('files.removeTitle')}
        body={t('files.removeBody')}
        confirmLabel={t('files.remove')}
        onConfirm={() => removing && remove(removing)}
        onClose={() => setRemoving(null)}
      />
      <Group justify="space-between" mb="xs">
        {bare ? (
          <Text size="sm" fw={500}>
            {heading}
          </Text>
        ) : (
          <Title order={5}>{heading}</Title>
        )}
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
                {t('files.add')}
              </Button>
            )}
          </FileButton>
        )}
      </Group>
      {links.data && all.length === 0 && (
        <Text size="sm" c="dimmed">
          {receipts ? t('files.noReceipts') : t('files.noPhotos')}
        </Text>
      )}
      {photos.length > 0 && (
        <SimpleGrid cols={{ base: 3, sm: 4, md: 6 }} spacing="xs">
          {photos.map((l) => (
            <div key={l.id} style={{ position: 'relative' }}>
              <UnstyledButton
                onClick={() => setViewing(l)}
                aria-label={t('files.open', { name: l.caption ?? t('files.photo') })}
                w="100%"
              >
                <Image
                  loading="lazy"
                  src={fileUrl(collectionId, l.attachment.id, l.attachment.hasThumbnail)}
                  alt={l.caption ?? ''}
                  radius="sm"
                  h={110}
                  fit="cover"
                />
              </UnstyledButton>
              {l.isPrimary && target !== 'modification' && (
                <Badge
                  size="xs"
                  color="brass"
                  style={{ position: 'absolute', top: 4, left: 4 }}
                  leftSection={<IconStar size={10} />}
                >
                  {t('files.main')}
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
                  {l.caption ?? l.attachment.originalFilename ?? t('files.file')}
                </Group>
              </Anchor>
              {canEdit && <LinkMenu link={l} onCaption={() => setCaptioning(l)} onRemove={() => setRemoving(l)} />}
            </Group>
          ))}
        </Stack>
      )}

      {viewing && (
        <Modal
          opened
          onClose={() => setViewing(null)}
          size="xl"
          title={viewing.caption ?? viewing.attachment.originalFilename ?? t('files.photoTitle')}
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
                {viewing.attachment.widthPx}×{viewing.attachment.heightPx} · {formatBytes(viewing.attachment.sizeBytes)}
              </Text>
              {canEdit && (
                <Group gap="xs">
                  {!viewing.isPrimary && target !== 'modification' && (
                    <Button
                      size="xs"
                      variant="default"
                      leftSection={<IconStar size={14} />}
                      onClick={() => patch(viewing, { isPrimary: true }).then(() => setViewing(null))}
                    >
                      {t('files.makeMain')}
                    </Button>
                  )}
                  <Button
                    size="xs"
                    variant="default"
                    leftSection={<IconPencil size={14} />}
                    onClick={() => setCaptioning(viewing)}
                  >
                    {t('files.caption')}
                  </Button>
                  <Button
                    size="xs"
                    variant="default"
                    color="red"
                    leftSection={<IconTrash size={14} />}
                    onClick={() => setRemoving(viewing)}
                  >
                    {t('files.remove')}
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
  const { t } = useTranslation('items');
  return (
    <Menu position="bottom-end">
      <Menu.Target>
        <ActionIcon
          variant="subtle"
          color="gray"
          size="sm"
          aria-label={t('files.actionsFor', { name: link.attachment.originalFilename ?? t('files.aFile') })}
        >
          <IconDots size={14} />
        </ActionIcon>
      </Menu.Target>
      <Menu.Dropdown>
        <Menu.Item leftSection={<IconPencil size={14} />} onClick={onCaption}>
          {t('files.caption')}
        </Menu.Item>
        <Menu.Item color="red" leftSection={<IconTrash size={14} />} onClick={onRemove}>
          {t('files.remove')}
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
  const { t } = useTranslation(['items', 'common']);
  const [text, setText] = useState(link.caption ?? '');
  return (
    <Modal opened onClose={onClose} title={t('files.caption')}>
      <Stack>
        <TextInput
          value={text}
          onChange={(e) => setText(e.currentTarget.value)}
          placeholder={t('files.captionPlaceholder')}
          aria-label={t('files.caption')}
          data-autofocus
        />
        <Group justify="flex-end">
          <Button variant="default" onClick={onClose}>
            {t('common:cancel')}
          </Button>
          <Button onClick={() => onSave(text.trim() || null)}>{t('files.save')}</Button>
        </Group>
      </Stack>
    </Modal>
  );
}
