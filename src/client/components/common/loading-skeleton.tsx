export function LoadingSkeleton() {
  return (
    <div role="status" aria-label="Loading" className="space-y-3">
      <span className="sr-only">Loading</span>
      {Array.from({ length: 4 }, (_, i) => (
        <div
          key={i}
          aria-hidden="true"
          className="h-16 rounded-lg bg-[var(--soft,#e2e8f0)] motion-safe:animate-pulse"
        />
      ))}
    </div>
  );
}
