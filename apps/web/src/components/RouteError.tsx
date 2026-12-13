// When a page fails to open (React audit RP-1, 2026-12-12). Pages now load their own file on
// first use, so a tab left open across a server update can ask for a file the update
// replaced: then RailTally reloads (at most once a minute) to get the new version. Anything
// else shows the shared load error with a reload button, instead of React Router's developer
// error screen.

import { Center } from '@mantine/core';
import { useEffect, useState } from 'react';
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

/** When the last automatic reload happened (0 = never, or storage is blocked). */
function lastReload(): number {
  try {
    return Number(sessionStorage.getItem(RELOADED) ?? 0);
  } catch {
    return 0;
  }
}

/** Notes this reload; false when storage is blocked (then no automatic reload, Codex review of 3f2351e). */
function noteReload(): boolean {
  try {
    sessionStorage.setItem(RELOADED, String(Date.now()));
    return true;
  } catch {
    return false;
  }
}

export function RouteError() {
  const error = useRouteError();
  // Reload at most once a minute, so a file that's really gone doesn't reload forever.
  // Worked out for each error: one boundary serves every page, so Back can bring a new error
  // to the same mounted RouteError (Codex review of 1a6576c).
  const [noStorageFor, setNoStorageFor] = useState<unknown>(null);
  const reloading = isMissingFile(error) && Date.now() - lastReload() > 60_000 && noStorageFor !== error;
  useEffect(() => {
    if (!reloading) return;
    if (noteReload()) page.reload();
    else setNoStorageFor(error);
  }, [reloading, error]);
  if (reloading) return null;
  return (
    <Center p="xl">
      <LoadError error={error} retry={() => page.reload()} />
    </Center>
  );
}
