/**
 * Shared name matching used by both the browser and the API.
 *
 * Names are compared without punctuation, capitalization, diacritics, or
 * letter/number spacing differences. This makes "GPT-4", "gpt4", and
 * "GPT 4" the same entity while still allowing genuinely different versions
 * such as "GPT-4" and "GPT-4o" to coexist.
 */

export function normalizeName(value) {
  return String(value ?? '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/([\p{L}])(\p{N})/gu, '$1 $2')
    .replace(/(\p{N})([\p{L}])/gu, '$1 $2')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .replace(/\s+/g, ' ');
}

export function compactName(value) {
  return normalizeName(value).replace(/\s+/g, '');
}

export function slugifyName(value) {
  return normalizeName(value).replace(/\s+/g, '-');
}

export function recordName(record) {
  return String(record?.name ?? record?.model_id ?? record?.benchmark_id ?? '');
}

/**
 * Allow an explicitly disambiguated model ID to coexist with a punctuation-
 * insensitive name collision. Ordinary creates and edits still reject duplicates.
 */
export function isExplicitModelDisambiguation(input, current, other) {
  const inputName = input.name ?? input.model ?? current?.name ?? '';
  const otherName = recordName(other);
  if (compactName(inputName) !== compactName(otherName) || String(inputName).trim() === otherName.trim()) {
    return false;
  }
  const candidateId = current?.model_id ?? input.model_id;
  const otherId = other.model_id;
  const candidateCanonicalId = slugifyName(current?.name ?? inputName);
  const otherCanonicalId = slugifyName(otherName);
  if (candidateId && candidateId !== candidateCanonicalId && candidateId !== otherId) return true;
  // During an edit, the other record may carry the explicit disambiguated ID
  // even when the record being edited still has its original canonical ID.
  return Boolean(current && otherId && otherId !== otherCanonicalId && otherId !== candidateId);
}

function levenshteinDistance(left, right) {
  const a = Array.from(left);
  const b = Array.from(right);
  if (a.length === 0) return b.length;
  if (b.length === 0) return 0 + a.length;

  let previous = Array.from({ length: b.length + 1 }, (_, index) => index);
  let twoRowsBack = null;
  for (let i = 1; i <= a.length; i += 1) {
    const current = [i];
    for (let j = 1; j <= b.length; j += 1) {
      current[j] = Math.min(
        current[j - 1] + 1,
        previous[j] + 1,
        previous[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
      // Optimal string alignment also treats an adjacent transposition as one edit.
      if (i > 1 && j > 1 && twoRowsBack
        && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        current[j] = Math.min(current[j], twoRowsBack[j - 2] + 1);
      }
    }
    twoRowsBack = previous;
    previous = current;
  }
  return previous[b.length];
}

/**
 * Return a 0–1 similarity score. The containment and token components make
 * partial names useful in search, while edit distance handles typos.
 */
export function similarity(left, right) {
  const a = normalizeName(left);
  const b = normalizeName(right);
  if (!a || !b) return 0;
  if (a === b || compactName(a) === compactName(b)) return 1;

  const aLength = Array.from(a).length;
  const bLength = Array.from(b).length;
  const longest = Math.max(aLength, bLength);
  const compactA = compactName(a);
  const compactB = compactName(b);
  const compactLongest = Math.max(Array.from(compactA).length, Array.from(compactB).length);
  const editScore = Math.max(
    1 - levenshteinDistance(a, b) / longest,
    compactLongest ? 1 - levenshteinDistance(compactA, compactB) / compactLongest : 0,
  );
  const containment = a.includes(b) || b.includes(a) || compactA.includes(compactB) || compactB.includes(compactA)
    ? Math.min(aLength, bLength) / longest
    : 0;

  const aTokens = a.split(' ');
  const bTokens = b.split(' ');
  const bTokenSet = new Set(bTokens);
  const overlap = aTokens.filter((token) => bTokenSet.has(token)).length;
  const tokenScore = overlap / Math.max(aTokens.length, bTokens.length);

  return Math.max(0, Math.min(1, Math.max(editScore, containment, tokenScore)));
}

/** Return { record, score } matches, best first. */
export function rankMatches(query, records, { limit = 8, threshold = 0.22 } = {}) {
  if (!Array.isArray(records)) return [];
  const normalizedQuery = normalizeName(query);
  if (!normalizedQuery) {
    return records.slice(0, limit).map((record) => ({ record, score: 1 }));
  }

  return records
    .map((record) => ({
      record,
      score: similarity(query, recordName(record)),
    }))
    .filter(({ score }) => score >= threshold)
    .sort((left, right) => {
      if (right.score !== left.score) return right.score - left.score;
      return recordName(left.record).localeCompare(recordName(right.record));
    })
    .slice(0, limit);
}

export function findSimilar(query, records, threshold = 0.8) {
  return rankMatches(query, records, { limit: Number.POSITIVE_INFINITY, threshold })
    .filter(({ record, score }) => {
      // Exact normalized matches are handled separately by the store.
      return score < 1 || compactName(recordName(record)) !== compactName(query);
    });
}

export const SIMILAR_NAME_THRESHOLD = 0.8;
