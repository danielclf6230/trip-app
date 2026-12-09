export function retainScheduleDays(storedDays, proposedDays) {
  const byDate = new Map(storedDays.map((day) => [day.date, day]));
  for (const day of proposedDays) {
    const stored = byDate.get(day.date);
    if (!stored || stored.id === day.id) byDate.set(day.date, day);
  }

  // Older clients create a new day ID when a previously hidden date returns.
  // Keep the original day's identity and copy any stops entered on the new ID.
  for (const day of proposedDays) {
    const kept = byDate.get(day.date);
    if (kept.id === day.id) continue;
    const existingIds = new Set(kept.items.map((item) => item.id));
    const added = day.items.filter((item) =>
      !existingIds.has(item.id) &&
      (item.place || item.time || item.duration || item.note || item.checked),
    );
    if (added.length) byDate.set(day.date, { ...kept, items: [...kept.items, ...added] });
  }

  return [...byDate.values()].sort((left, right) => left.date.localeCompare(right.date));
}

export function tripForClient(trip, includeAllDays) {
  const { receipts: _receipts, ...publicTrip } = trip;
  if (includeAllDays) return publicTrip;
  return {
    ...publicTrip,
    days: trip.days
      .filter((day) => day.date >= trip.startDate && day.date <= trip.endDate && trip.startDate)
      .slice(0, 60),
  };
}
