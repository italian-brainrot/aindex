const COMPACT_MULTIPLIERS = {
  k: 1e3,
  m: 1e6,
  b: 1e9,
  t: 1e12,
};

const INVALID_NUMBER_MESSAGE = 'must be a finite number with an optional K, M, B, or T suffix (for example, 4B).';

/**
 * Parse a number, optionally followed by K, M, B, or T.
 * Plain numbers and scientific notation remain supported.
 */
export function parseCompactNumber(value) {
  if (typeof value === 'number') {
    if (Number.isFinite(value)) return value;
    throw new TypeError(INVALID_NUMBER_MESSAGE);
  }
  if (typeof value !== 'string') throw new TypeError(INVALID_NUMBER_MESSAGE);

  const match = value.trim().match(
    /^([+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?)(?:\s*([kmbt]))?$/i,
  );
  if (!match) throw new TypeError(INVALID_NUMBER_MESSAGE);

  const multiplier = match[2] ? COMPACT_MULTIPLIERS[match[2].toLowerCase()] : 1;
  const number = Number(match[1]) * multiplier;
  if (!Number.isFinite(number)) throw new TypeError(INVALID_NUMBER_MESSAGE);
  return number;
}
