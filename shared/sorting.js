function isMissing(value) {
  return value === null
    || value === undefined
    || value === ''
    || (typeof value === 'number' && !Number.isFinite(value));
}

/**
 * Compare two display values. Missing values always sort last, in either direction.
 */
export function compareSortValues(left, right, direction = 'asc') {
  const leftMissing = isMissing(left);
  const rightMissing = isMissing(right);
  if (leftMissing || rightMissing) {
    if (leftMissing && rightMissing) return 0;
    return leftMissing ? 1 : -1;
  }

  const numeric = (typeof left === 'number' || typeof left === 'boolean')
    && (typeof right === 'number' || typeof right === 'boolean');
  const comparison = numeric
    ? Number(left) - Number(right)
    : String(left).localeCompare(String(right), 'en', { numeric: true, sensitivity: 'base' });
  return direction === 'desc' ? -comparison : comparison;
}

/**
 * Return a stably sorted copy of records using named value accessors.
 */
export function sortRecords(records, sort, getters) {
  const getValue = getters[sort?.key];
  if (typeof getValue !== 'function') return records.slice();

  const direction = sort?.direction === 'desc' ? 'desc' : 'asc';
  return records
    .map((record, index) => ({ record, index, value: getValue(record) }))
    .sort((left, right) => compareSortValues(left.value, right.value, direction) || left.index - right.index)
    .map(({ record }) => record);
}
