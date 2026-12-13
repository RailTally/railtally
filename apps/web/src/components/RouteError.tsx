// When a page fails to open (React audit RP-1, 2026-12-12). Pages now load their own file on
// first use, so a tab left open across a server update can ask for a file the update
// replaced: then RailTally reloads (at most once a minute) to get the new version. Anything
// else shows the shared load error with a reload button, instead of React Router's developer
// error screen.

import { Center } from '@mantine/core';
import { useEffect } from 'react';
import { useRouteError } from 'react-router';
import { LoadError } from './LoadError.tsx';

const RELOADED = 'railtally.reloadedForUpdate';

/** Reloads the app (an object, so tests can watch it). */
export const page = { reload: () => window.location.reload() };

/** Browsers word a failed dynamic import differently; these cover Chrome, Firefox and Safari. */
export function isMissingFile(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /dynamically imported module|Importing a module script failed|error loading dynamically imported module/i.test(
    message,
  );
}

export function RouteError() {
  const error = useRouteError();
  // Reload at most once a minute, so a file that's really gone doesn't reload forever.
  const last = Number(sessionStorage.getItem(RELOADED) ?? 0);
  const reloading = isMissingFile(error) && Date.now() - last > 60_000;
  useEffect(() => {
    if (!reloading) return;
    sessionStorage.setItem(RELOADED, String(Date.now()));
    page.reload();
  }, [reloading]);
  if (reloading) return null;
  return (
    <Center p="xl">
      <LoadError error={error} retry={() => page.reload()} />
    </Center>
  );
}
