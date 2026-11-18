const kyivFormatter = new Intl.DateTimeFormat('en', {
  timeZone: 'Europe/Kyiv', year: 'numeric', month: '2-digit', day: '2-digit',
});

export function kyivDate(instant: Date) {
  const parts = Object.fromEntries(kyivFormatter.formatToParts(instant).map(({ type, value }) => [type, value]));
  return `${parts.year}-${parts.month}-${parts.day}`;
}

export function diaryDates(start: string, end: string) {
  const dates: string[] = [];
  const last = Date.parse(end);
  for (let day = Date.parse(start); day <= last; day += 86_400_000) {
    dates.push(new Date(day).toISOString().slice(0, 10));
  }
  return dates;
}
