// Pure helpers for the voice loop. No DOM access, so they are unit tested in Node.

/** Lowercase words, punctuation stripped. "Bulk Order #56." -> ["bulk", "order", "#56"] */
export function words(text) {
  return String(text)
    .toLowerCase()
    .replace(/[^\p{L}\p{N}#\s]/gu, ' ')
    .split(/\s+/)
    .filter(Boolean);
}

/**
 * True when what the microphone heard is mostly Cedric's own voice from the speakers:
 * 60% or more of the heard words appear in what Cedric is saying.
 */
export function isLikelyEcho(heard, spoken) {
  const heardWords = words(heard);
  if (heardWords.length === 0) return true;
  const spokenWords = new Set(words(spoken));
  if (spokenWords.size === 0) return false;
  const hits = heardWords.filter((w) => spokenWords.has(w)).length;
  return hits / heardWords.length >= 0.6;
}

/** Interim speech that should cut Cedric off: two or more words that are not an echo. */
export function isBargeIn(interim, spoken) {
  return words(interim).length >= 2 && !isLikelyEcho(interim, spoken);
}
