import assert from "node:assert/strict";
import test from "node:test";
import { mergeTripChanges } from "./trip-merge.js";
import { retainScheduleDays, tripForClient } from "./trip-schedule.js";

const originalDay = {
  id: "original-day",
  date: "2027-03-14",
  completed: false,
  items: [{ id: "museum", place: "Museum", time: "10:00", checked: true }],
};
const blank = { id: "test-stop", place: "", time: "", duration: "", note: "", checked: false };
const testDay = { id: "test-day", date: "2027-05-01", completed: false, items: [blank] };
const original = { startDate: originalDay.date, endDate: originalDay.date, days: [originalDay] };

function save(stored, proposed, base) {
  const merged = base ? mergeTripChanges(base, proposed, stored) : proposed;
  return { ...merged, days: retainScheduleDays(stored.days, merged.days) };
}

test("older PATCH and PUT clients can move dates and restore the same saved schedule", () => {
  for (const usePatch of [true, false]) {
    const moved = { startDate: testDay.date, endDate: testDay.date, days: [testDay] };
    const saved = save(original, moved, usePatch ? original : undefined);
    assert.deepEqual(tripForClient(saved, false).days, [testDay]);
    assert.deepEqual(tripForClient(saved, true).days, [originalDay, testDay]);

    const returning = { ...original, days: [{ ...originalDay, id: "replacement", items: [blank] }] };
    const restored = save(saved, returning, usePatch ? moved : undefined);
    assert.deepEqual(tripForClient(restored, false), original);
  }
});

test("moving dates preserves a companion's edits and explicit stop deletions still work", () => {
  const updatedDay = { ...originalDay, items: [{ ...originalDay.items[0], time: "11:00" }] };
  const updated = { ...original, days: [updatedDay] };
  const moved = { startDate: testDay.date, endDate: testDay.date, days: [testDay] };
  const saved = save(updated, moved, original);
  assert.deepEqual(saved.days, [updatedDay, testDay]);

  const cleared = { ...original, days: [{ ...updatedDay, items: [] }] };
  assert.deepEqual(save(saved, cleared, updated).days, [cleared.days[0], testDay]);
});
