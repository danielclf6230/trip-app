import { readCsv } from "./scheduleCsv.js";

const columns = [
  "trip_tools_schedule_v1", "date", "id", "place", "time", "duration", "note",
  "checked", "completed", "start_date", "end_date",
];
export const maxBackupSize = 1_000_000;
const unsafeCell = /^(?:\s*[=+@-]|[\t\r\n]|')/;
const datePattern = /^\d{4}-\d{2}-\d{2}$/;
const timePattern = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
const hasContent = (item) => item.place || item.time || item.duration || item.note || item.checked;

function quote(value) {
  const text = String(value ?? "");
  const escaped = unsafeCell.test(text) ? "'" + text : text;
  return '"' + escaped.replaceAll('"', '""') + '"';
}

export function exportScheduleCsv(trip) {
  const records = [["trip", "", "", "", "", "", "", "", "", trip.startDate, trip.endDate]];
  [...trip.days].sort((a, b) => a.date.localeCompare(b.date)).forEach((day) => {
    records.push(["day", day.date, day.id, "", "", "", "", "", day.completed]);
    day.items.forEach((item) => records.push([
      "stop", day.date, item.id, item.place, item.time, item.duration, item.note, item.checked,
    ]));
  });
  return "\uFEFF" + [columns, ...records].map((row) =>
    columns.map((_, index) => quote(row[index])).join(","),
  ).join("\r\n");
}

export function isScheduleBackup(source) {
  return /^\uFEFF?"?trip_tools_schedule_v\d+"?,/.test(source);
}

function validDate(value) {
  if (!datePattern.test(value)) return false;
  const date = new Date(value + "T00:00:00Z");
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

export function parseScheduleBackup(source) {
  if (source.length > maxBackupSize) throw new Error("This schedule backup is larger than 1 MB.");
  const [header, trip, ...rows] = readCsv(source);
  if (JSON.stringify(header) !== JSON.stringify(columns) || trip?.[0] !== "trip" || trip.length !== columns.length) {
    throw new Error("This Trip Tools backup has an unsupported format.");
  }
  const [startDate, endDate] = trip.slice(9);
  if ((startDate && !validDate(startDate)) || (endDate && !validDate(endDate))) {
    throw new Error("The backup has an invalid trip date.");
  }
  const days = new Map();
  const ids = new Set();
  for (const [index, record] of rows.entries()) {
    const [kind, date, id, place, time, duration, note, checked, completed] = record.map((value) =>
      value.startsWith("'") && unsafeCell.test(value.slice(1)) ? value.slice(1) : value,
    );
    const invalid = () => new Error("Invalid schedule backup entry on row " + (index + 3) + ".");
    if (record.length !== columns.length || !validDate(date) || !id || id.length > 100 || ids.has(id)) throw invalid();
    ids.add(id);
    if (kind === "day" && !days.has(date) && ["true", "false"].includes(completed)) {
      days.set(date, { id, date, completed: completed === "true", items: [] });
      continue;
    }
    const day = days.get(date);
    if (kind !== "stop" || !day || day.items.length >= 500 || place.length > 160 ||
        (time && !timePattern.test(time)) || duration.length > 80 || note.length > 500 ||
        !["true", "false"].includes(checked)) throw invalid();
    day.items.push({ id, place, time, duration, note, checked: checked === "true" });
  }
  return { startDate, endDate, days: [...days.values()] };
}

export function restoreScheduleBackup(trip, backup) {
  const days = new Map(trip.days.map((day) => [day.date, day]));
  for (const saved of backup.days) {
    const existing = days.get(saved.date);
    if (!existing?.items.some(hasContent)) {
      days.set(saved.date, { ...saved, id: existing?.id ?? saved.id });
      continue;
    }
    // IDs match the original schedule. Also recognize stops restored earlier from ordinary CSVs.
    const existingIds = new Set(existing.items.map((item) => item.id));
    const savedIds = new Set(saved.items.map((item) => item.id));
    const details = (item) => JSON.stringify([item.place, item.time, item.duration, item.note]);
    const available = new Map();
    for (const item of existing.items) {
      if (!savedIds.has(item.id)) {
        const key = details(item);
        available.set(key, (available.get(key) ?? 0) + 1);
      }
    }
    const missing = saved.items.filter((item) => {
      if (!hasContent(item) || existingIds.has(item.id)) return false;
      const key = details(item);
      const matches = available.get(key) ?? 0;
      if (!matches) return true;
      available.set(key, matches - 1);
      return false;
    });
    if (existing.items.length + missing.length > 500) throw new Error("A day would exceed 500 stops.");
    if (missing.length) days.set(saved.date, { ...existing, items: [...existing.items, ...missing] });
  }
  const validRange = backup.startDate && backup.endDate && backup.startDate <= backup.endDate;
  return {
    ...trip,
    ...(validRange ? { startDate: backup.startDate, endDate: backup.endDate } : {}),
    days: [...days.values()].sort((a, b) => a.date.localeCompare(b.date)),
  };
}
