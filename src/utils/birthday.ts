export type BirthdayDate = {
  month: number;
  day: number;
};

export function parseBirthdayDate(input: string): BirthdayDate | null {
  const parts = input
    .trim()
    .split(/[-/]/)
    .map((part) => part.trim());
  if (parts.length !== 2 && parts.length !== 3) return null;

  const numbers = parts.map((part) => Number(part));
  if (numbers.some((number) => !Number.isInteger(number))) return null;

  let month: number;
  let day: number;

  if (parts.length === 3) {
    const [year, first, second] = numbers;
    if (year === undefined || first === undefined || second === undefined)
      return null;
    if (year < 1900 || year > 2200) return null;
    month = first;
    day = second;
  } else {
    month = numbers[0]!;
    day = numbers[1]!;
  }

  return isValidBirthdayDate(month, day) ? { month, day } : null;
}

export function isValidBirthdayDate(month: number, day: number) {
  if (
    !Number.isInteger(month) ||
    !Number.isInteger(day) ||
    month < 1 ||
    month > 12 ||
    day < 1
  )
    return false;
  const daysInMonth = new Date(Date.UTC(2000, month, 0)).getUTCDate();
  return day <= daysInMonth;
}

export function dateInTimeZone(timeZone: string, now = new Date()) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(now);

  const read = (type: "year" | "month" | "day") =>
    Number(parts.find((part) => part.type === type)?.value);

  const year = read("year");
  const month = read("month");
  const day = read("day");

  return {
    month,
    day,
    dateKey: `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`,
  };
}

export function formatMonthDay(month: number, day: number) {
  return new Intl.DateTimeFormat("en-US", {
    month: "long",
    day: "numeric",
    timeZone: "UTC",
  }).format(new Date(Date.UTC(2000, month - 1, day)));
}
