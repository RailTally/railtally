// The RailTally mark, drawn by the maintainer in Inkscape (roadmap L3, 2026-12-01): four ties behind two
// rails, crossed by the tally stroke. Same shapes as apps/web/public/favicon.svg. Colours come
// from --rt-logo-* in theme.ts, so dark mode gets lighter greens.
//
// The logo drawing (the shapes below) is a trademark and isn't covered by the AGPL: see
// BRANDING.md. A fork you share should replace it with its own mark.

const TIES = [4.751, 10.983, 17.214, 23.445];
const RAILS = [9.418, 20.031];

export function LogoMark({ size = 28 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" role="img" aria-label="RailTally">
      {TIES.map((x) => (
        <rect key={x} x={x} y="5.981" width="3.906" height="20.039" rx="1.34" ry="1.5" fill="var(--rt-logo-tie)" />
      ))}
      {RAILS.map((y) => (
        <rect key={y} x="0.133" y={y} width="31.735" height="2.52" rx="1.24" ry="1.25" fill="var(--rt-logo-rail)" />
      ))}
      <rect
        x="-8.044"
        y="19.533"
        width="29.754"
        height="2.947"
        rx="1.495"
        ry="1.473"
        transform="matrix(0.92265 -0.38563 0.46153 0.88712 0 0)"
        fill="var(--rt-logo-tally)"
      />
    </svg>
  );
}
