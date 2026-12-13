// Mantine's FileButton, cleared after every pick (pre-beta review 2026-12-10). A file input
// fires no change event when the same file is chosen again, so without this, picking the same
// file a second time (after an error, a cancelled confirmation or an undo) did nothing.

import { type FileButtonProps, FileButton as MantineFileButton } from '@mantine/core';
import { useRef } from 'react';

export function FileButton<Multiple extends boolean = false>(props: FileButtonProps<Multiple>) {
  const reset = useRef<() => void>(null);
  const { onChange } = props;
  return (
    <MantineFileButton
      {...props}
      resetRef={reset}
      onChange={(payload) => {
        // The File objects stay readable after the input is cleared.
        onChange(payload);
        reset.current?.();
      }}
    />
  );
}
