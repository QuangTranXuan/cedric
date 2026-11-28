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

/**
 * Collects final speech results into one user turn. Chrome finalizes a result after a short
 * pause, so one sentence can arrive in pieces; the turn is sent only after `delayMs` with no
 * new speech. Interim results (the user still talking) push the deadline back.
 * @param {{
 *   delayMs: number,
 *   onTurn: (text: string) => void,
 *   setTimer?: (fn: () => void, ms: number) => unknown,
 *   clearTimer?: (id: any) => void,
 * }} options timers are injectable for tests
 */
export function createTurnBuffer({ delayMs, onTurn, setTimer = setTimeout, clearTimer = clearTimeout }) {
  let parts = [];
  let timer = null;

  const cancelTimer = () => {
    if (timer !== null) clearTimer(timer);
    timer = null;
  };
  const flush = () => {
    cancelTimer();
    if (parts.length === 0) return;
    const text = parts.join(' ');
    parts = [];
    onTurn(text);
  };
  const arm = () => {
    cancelTimer();
    timer = setTimer(flush, delayMs);
  };

  return {
    addFinal(text) {
      parts = [...parts, text];
      arm();
    },
    heardInterim() {
      if (parts.length > 0) arm();
    },
    pending: () => parts.join(' '),
    flush,
    clear() {
      cancelTimer();
      parts = [];
    },
  };
}
