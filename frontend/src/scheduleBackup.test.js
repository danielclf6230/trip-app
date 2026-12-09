import assert from "node:assert/strict";
import test from "node:test";
import { exportScheduleCsv, isScheduleBackup, parseScheduleBackup, restoreScheduleBackup } from "./scheduleBackup.js";

const stop = {
  id: "museum", place: "東京, 美術館", time: "10:30", duration: "2h",
  note: '=SUM(1,2)\nTake the "north" entrance', checked: true,
};
const trip = {
  startDate: "2027-01-22",
  endDate: "2027-01-24",
  days: [
    { id: "first", date: "2027-01-22", completed: true, items: [stop] },
    { id: "second", date: "2027-01-23", completed: false, items: [] },
    { id: "hidden", date: "2027-02-02", completed: false, items: [{ ...stop, id: "hidden-stop", note: "'A literal quote" }] },
  ],
};

test("schedule exports round-trip dates, empty days, hidden stops and completion flags", () => {
  const csv = exportScheduleCsv(trip);
  assert.equal(isScheduleBackup(csv), true);
  assert.ok(csv.includes("\"'=SUM"));
  assert.deepEqual(parseScheduleBackup(csv), trip);
});

test("backup restores original dates and missing days without reverting an edited stop", () => {
  const edited = { ...stop, note: "New note after backup" };
  const current = {
    startDate: "2027-03-01", endDate: "2027-03-02",
    days: [{ ...trip.days[0], items: [edited] }],
  };
  const restored = restoreScheduleBackup(current, parseScheduleBackup(exportScheduleCsv(trip)));
  assert.equal(restored.startDate, trip.startDate);
  assert.equal(restored.days.length, 3);
  assert.equal(restored.days[0].items[0], edited);
  assert.deepEqual(restoreScheduleBackup(restored, trip), restored);
});
