import "server-only";

const months =
  "January February March April May June July August September October November December".split(
    " ",
  );
const namedDate = String.raw`([A-Za-z]{3,9})\s+(\d{1,2}),?\s+(\d{4})(?=\s|$)`;
const issued = new RegExp(
  String.raw`(?:^| {3,})(?:date issued|issue date|invoice date|date)\s*:?\s*${namedDate}`,
  "i",
);
const due = new RegExp(
  String.raw`(?:^| {3,})(?:payment due(?: date)?|due date|due)\s*:?\s*${namedDate}`,
  "i",
);
const wrappedPayment = new RegExp(
  String.raw`(?:^| {3,})payment {3,}${namedDate}\s*$`,
  "i",
);
const wrappedDue = /(?:^| {3,})due\s*:\s*$/i;

function iso(match: RegExpExecArray | null) {
  if (!match) return null;
  const name = match[1].toLowerCase();
  const month = months.findIndex((label) => {
    const lower = label.toLowerCase();
    return name === lower || name === lower.slice(0, 3);
  });
  const day = Number(match[2]);
  const year = Number(match[3]);
  if (month < 0 || year < 1900) return null;
  const value = new Date(Date.UTC(year, month, day));
  return value.getUTCMonth() === month && value.getUTCDate() === day
    ? value.toISOString().slice(0, 10)
    : null;
}

export function printedReviewDates(text: string) {
  const issueDates = new Set<string>();
  const dueDates = new Set<string>();
  const lines = text.split("\n");
  for (const [index, line] of lines.entries()) {
    const issueDate = iso(issued.exec(line));
    if (issueDate) issueDates.add(issueDate);
    const dueDate =
      iso(due.exec(line)) ??
      (wrappedDue.test(lines[index + 1] ?? "")
        ? iso(wrappedPayment.exec(line))
        : null);
    if (dueDate) dueDates.add(dueDate);
  }
  return { issueDates, dueDates };
}
