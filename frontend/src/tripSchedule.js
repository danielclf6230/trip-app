const maxTripDays = 60;

export function datesBetween(start, end) {
  if (!start || !end || end < start) return [];
  const dates = [];
  const cursor = new Date(`${start}T00:00:00Z`);
  if (Number.isNaN(cursor.getTime())) return dates;
  for (let index = 0; index < maxTripDays; index += 1) {
    const date = cursor.toISOString().slice(0, 10);
    if (date > end) break;
    dates.push(date);
    if (date === end) break;
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }
  return dates;
}

export function visibleScheduleDays(days, dates) {
  const byDate = new Map(days.map((day) => [day.date, day]));
  return dates.map((date) => byDate.get(date)).filter(Boolean);
}

export function changeTripDates(trip, field, value, createDay) {
  const updated = { ...trip, [field]: value };
  const dates = datesBetween(updated.startDate, updated.endDate);
  const existing = new Set(trip.days.map((day) => day.date));
  const newDays = dates.filter((date) => !existing.has(date)).map(createDay);
  return { ...updated, days: [...trip.days, ...newDays] };
}
