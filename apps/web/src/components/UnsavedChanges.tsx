// Long forms (an item, an order) warn before their unsaved changes are thrown away (web design
// audit WD-7, 2026-12-12): another page in the app, the tab bar, the browser's back button
// (React Router's useBlocker: needs the data router in App.tsx), and closing or reloading the
// tab (the browser's own "Leave site?" question). Saving and Cancel call `allowLeave()` first,
// so they never ask.
//
// useJumpToFirstError: after a failed save, focus (and scroll to) the first field marked in
// red, so on a phone "Save" doesn't seem to do nothing when the error is screens above it.

import { Button, Group, Modal, Stack, Text } from '@mantine/core';
import { type RefObject, useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useBlocker } from 'react-router';
import { noteUnsavedForm } from '../lib/pwa.ts';

export function useUnsavedChanges(dirty: boolean) {
  const { t } = useTranslation('common');
  const allowed = useRef(false);
  const blocker = useBlocker(
    ({ currentLocation, nextLocation }) =>
      dirty &&
      !allowed.current &&
      (currentLocation.pathname !== nextLocation.pathname || currentLocation.search !== nextLocation.search),
  );
  // A new version waits rather than reloading under this form (lib/pwa.ts).
  useEffect(() => {
    if (!dirty) return;
    noteUnsavedForm(1);
    return () => noteUnsavedForm(-1);
  }, [dirty]);
  useEffect(() => {
    if (!dirty) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      if (allowed.current) return;
      e.preventDefault();
      // Older browsers need returnValue set to show their question.
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [dirty]);

  const prompt = (
    <Modal opened={blocker.state === 'blocked'} onClose={() => blocker.reset?.()} title={t('unsaved.title')}>
      <Stack>
        <Text size="sm">{t('unsaved.body')}</Text>
        <Group justify="flex-end">
          <Button variant="default" onClick={() => blocker.reset?.()} data-autofocus>
            {t('unsaved.stay')}
          </Button>
          <Button color="red" onClick={() => blocker.proceed?.()}>
            {t('unsaved.leave')}
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
  /**
   * Call just before a page change the person asked for (after saving, or Cancel). A Ctrl-,
   * Cmd-, Shift- or middle-click on a link opens a new tab and leaves this form open, so it
   * doesn't count (Codex review of 77392e8).
   */
  const allowLeave = useCallback(
    (e?: { ctrlKey: boolean; metaKey: boolean; shiftKey: boolean; altKey: boolean; button: number }) => {
      if (e && (e.ctrlKey || e.metaKey || e.shiftKey || e.altKey || e.button !== 0)) return;
      allowed.current = true;
    },
    [],
  );
  return { prompt, allowLeave };
}

/**
 * `ref` goes on the form's outer element; `jump()` after a failed save moves focus to the
 * first field Mantine marked invalid (aria-invalid) once the errors are on screen.
 */
export function useJumpToFirstError(): { ref: RefObject<HTMLDivElement | null>; jump: () => void } {
  const ref = useRef<HTMLDivElement | null>(null);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (tick === 0) return;
    const field = ref.current?.querySelector<HTMLElement>('[aria-invalid="true"]');
    if (!field) return;
    field.scrollIntoView?.({ block: 'center' });
    field.focus({ preventScroll: true });
  }, [tick]);
  const jump = useCallback(() => setTick((n) => n + 1), []);
  return { ref, jump };
}
