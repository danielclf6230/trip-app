export function lineRegion(box, width, height) {
  const x0 = Math.max(0, Math.min(width, box.x0));
  const y0 = Math.max(0, Math.min(height, box.y0));
  const x1 = Math.max(x0, Math.min(width, box.x1));
  const y1 = Math.max(y0, Math.min(height, box.y1));
  return {
    left: 100 * x0 / width, top: 100 * y0 / height,
    width: 100 * (x1 - x0) / width, height: 100 * (y1 - y0) / height,
  };
}

export function cameraMoved(before, after) {
  if (Math.abs(before.aspect - after.aspect) > 1) return true;
  let total = 0;
  let changed = 0;
  for (let index = 0; index < before.levels.length; index += 1) {
    const delta = Math.abs(before.levels[index] - after.levels[index]);
    total += delta;
    if (delta > 12) changed += 1;
  }
  return total / before.levels.length >= 5 || changed / before.levels.length >= 0.09;
}
