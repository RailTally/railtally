// The guide's logo, inline, so it follows the guide's own light/dark switch (FD-7). As an
// <img> its colours followed the operating system's setting instead (the file picks its dark
// colours with `prefers-color-scheme`). The drawing and colours still come from
// docs/guide/public/logo.svg, one of the four logo copies kept in step (CLAUDE.md): this only
// rewrites its style so the rules apply to this one <svg> and the dark ones under `.dark`.

const DARK = '@media (prefers-color-scheme:dark){';

/** Puts `scope ` before every selector in plain rules like `.tie{fill:#2e5e47}.rail{...}`. */
function prefix(rules: string, scope: string): string {
  return rules.replace(
    /([^{}]+)\{/g,
    (_, selectors: string) =>
      `${selectors
        .split(',')
        .map((s) => `${scope} ${s.trim()}`)
        .join(',')}{`,
  );
}

/**
 * The logo file as inline SVG markup with scoped colours, or null when the file no longer has
 * the shape this expects (then the guide keeps showing the plain <img> logo).
 */
export function inlineLogo(svg: string): string | null {
  const style = svg.match(/<style>([^<]*)<\/style>/);
  const css = style?.[1];
  if (!style || !css) return null;
  const at = css.indexOf(DARK);
  if (at < 0 || !css.endsWith('}')) return null;
  const light = css.slice(0, at);
  const dark = css.slice(at + DARK.length, -1);
  if (!/^(?:[^{}]+\{[^{}]*\})+$/.test(light) || !/^(?:[^{}]+\{[^{}]*\})+$/.test(dark)) return null;
  const scoped = prefix(light, '.rt-logo') + prefix(dark, '.dark .rt-logo');
  return svg
    .replace(style[0], `<style>${scoped}</style>`)
    .replace(/<title>[^<]*<\/title>/, '')
    .replace('<svg ', '<svg aria-hidden="true" focusable="false" ');
}
