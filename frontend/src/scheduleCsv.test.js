import test from 'node:test';
import assert from 'node:assert/strict';
import { parseScheduleCsv, replaceImportedStops, restoreImportedStops } from './scheduleCsv.js';
const days = [{ id: 'd1', date: '2026-10-10', completed: false, items: [] }, { id: 'd2', date: '2026-10-11', completed: false, items: [] }];
test('reads BOM, quoted commas, escaped quotes, multiline notes, and day numbers', () => {
  const stops = parseScheduleCsv('\uFEFFday,place,time,duration,note\r\n1,"Lunch, station",9:30,1h,"Line one\nLine ""two"""', days);
  assert.equal(stops[0].place, 'Lunch, station'); assert.equal(stops[0].time, '09:30');
  assert.equal(stops[0].note, 'Line one\nLine "two"'); assert.equal(stops[0].date, days[0].date);
});
test('rejects invalid dates, times, and malformed CSV without modifying a plan', () => {
  assert.throws(() => parseScheduleCsv('date,place\n2026-10-12,Temple', days));
  assert.throws(() => parseScheduleCsv('day,place,time\n1,Temple,25:00', days));
  assert.throws(() => parseScheduleCsv('day,place\n1,"Temple', days));
});
test('replaces the schedule across every day, including days absent from the CSV', () => {
  const existing = { id: 'old', place: 'Hotel', time: '', duration: '', note: '', checked: true };
  const plan = [{ ...days[0], completed: true, items: [existing] }, { ...days[1], completed: true, items: [existing] }];
  const result = replaceImportedStops(plan, parseScheduleCsv('day,place\n1,Temple', days), () => 'new');
  assert.deepEqual(result[0].items, [{ id: 'new', place: 'Temple', time: '', duration: '', note: '', checked: false }]);
  assert.deepEqual(result[1].items, []);
  assert.equal(result[0].completed, false); assert.equal(result[1].completed, false);
  assert.equal(plan[0].items[0], existing); assert.equal(plan[1].items[0], existing);
});

test('restores missing stops without resetting edited stops, progress, or untouched days', () => {
  const existing = { id: 'saved', place: 'Temple', time: '15:00', note: 'My note', checked: true };
  const plan = [{ ...days[0], completed: true, items: [existing] }, days[1]];
  const rows = parseScheduleCsv('day,place,time\n1,Temple,09:00\n1,Temple,15:00\n1,Park,16:00', days);
  let count = 0;
  const restored = restoreImportedStops(plan, rows, () => `restored-${++count}`);
  assert.equal(restored[0].completed, true);
  assert.equal(restored[0].items[0], existing);
  assert.deepEqual(restored[0].items.slice(1).map((item) => [item.place, item.time]), [['Temple', '09:00'], ['Park', '16:00']]);
  assert.equal(restored[1], days[1]);
  assert.deepEqual(restoreImportedStops(restored, rows, () => 'retry'), restored);
});
