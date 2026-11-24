// Placeholder mark until the human-drawn logo (roadmap 1.16b) lands: four ties, two rails
// and the tally stroke, in the palette colours.

export function LogoMark({ size = 28 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" role="img" aria-label="RailTally">
      <rect x="3" y="11" width="26" height="3" rx="1.5" fill="var(--mantine-color-brass-5)" />
      <rect x="3" y="19" width="26" height="3" rx="1.5" fill="var(--mantine-color-brass-5)" />
      {[7, 13, 19, 25].map((x) => (
        <rect key={x} x={x - 2} y="6" width="4" height="20" rx="2" fill="var(--mantine-color-rtgreen-7)" />
      ))}
      <rect
        x="4"
        y="15"
        width="25"
        height="3.2"
        rx="1.6"
        fill="var(--mantine-color-brass-4)"
        transform="rotate(-22 16 16.5)"
      />
    </svg>
  );
}
