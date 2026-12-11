// Symbols are copied from the live legacy frontend.
export function LegacyIcon({ name }: { name: string }) {
  return (
    <svg
      className="icon"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      aria-hidden="true"
      focusable="false"
    >
      <use href={`/legacy-ui/icons.svg#${name}`} />
    </svg>
  );
}
