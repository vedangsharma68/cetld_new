import { Button } from "../ui/button";
export function ErrorState({
  onRetry,
  title = "Something went wrong",
  message = "We could not load this. Try again.",
}: {
  onRetry?: () => void;
  title?: string;
  message?: string;
}) {
  return (
    <section
      role="alert"
      className="rounded-xl border border-[var(--line,#fee2e2)] bg-[var(--white,#fff)] p-5 text-[var(--ink,#172124)] sm:p-8"
    >
      <h2 className="font-semibold">{title}</h2>
      <p className="my-3 text-sm text-[var(--muted,#475569)]">{message}</p>
      {onRetry && (
        <Button
          type="button"
          onClick={onRetry}
          variant="outline"
          className="border-[var(--line,#cbd5e1)] bg-[var(--white,#fff)] hover:bg-[var(--soft,#f8fafc)]"
        >
          Try again
        </Button>
      )}
    </section>
  );
}
