import assert from "node:assert/strict";
import test from "node:test";
import { changeTripDates, datesBetween, visibleScheduleDays } from "./tripSchedule.js";

const emptyStop = () => ({ place: "", time: "", duration: "", note: "", checked: false });
const createDay = (date) => ({ id: date, date, completed: false, items: [emptyStop()] });
const originalDay = {
  id: "original",
  date: "2027-03-14",
  completed: true,
  items: [{ ...emptyStop(), id: "stop", place: "Museum", checked: true }],
};
const originalTrip = {
  startDate: originalDay.date,
  endDate: originalDay.date,
  days: [originalDay],
};
const visible = (trip) => visibleScheduleDays(trip.days, datesBetween(trip.startDate, trip.endDate));

test("restores the original day after moving both dates and reopening the saved trip", () => {
  const reversed = changeTripDates(originalTrip, "startDate", "2027-05-01", createDay);
  assert.deepEqual(visible(reversed), []);
  const moved = changeTripDates(reversed, "endDate", "2027-05-01", createDay);
  assert.deepEqual(visible(moved).map((day) => day.date), ["2027-05-01"]);

  const reloaded = JSON.parse(JSON.stringify(moved));
  const resetEnd = changeTripDates(reloaded, "endDate", originalTrip.endDate, createDay);
  const restored = changeTripDates(resetEnd, "startDate", originalTrip.startDate, createDay);
  assert.deepEqual(visible(restored), [originalDay]);
  assert.equal(restored.days.length, 2);
});

test("keeps the same day when a date is cleared, and lists days by date", () => {
  const cleared = changeTripDates(originalTrip, "startDate", "", createDay);
  assert.deepEqual(visible(cleared), []);
  const extended = changeTripDates(cleared, "startDate", "2027-03-13", createDay);
  assert.deepEqual(visible(extended).map((day) => day.date), ["2027-03-13", "2027-03-14"]);
  assert.equal(visible(extended)[1], originalDay);
});
