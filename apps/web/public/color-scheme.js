// Apply the saved Light/Dark/System choice before the app loads, so the page doesn't flash
// the wrong colours. Mantine keeps the choice in this localStorage key ("auto" = System).
try {
  const saved = localStorage.getItem('mantine-color-scheme-value');
  const scheme =
    saved === 'light' || saved === 'dark'
      ? saved
      : window.matchMedia('(prefers-color-scheme: dark)').matches
        ? 'dark'
        : 'light';
  document.documentElement.setAttribute('data-mantine-color-scheme', scheme);
} catch (_) {
  // Storage blocked (private mode etc.): Mantine falls back to the system setting.
}
