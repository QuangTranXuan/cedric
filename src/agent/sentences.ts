/**
 * Cuts streamed model text into sentences so speech can start before the reply is complete.
 * Push deltas in; complete sentences come out. Call flush() at the end for the remainder.
 */
export class SentenceSplitter {
  private buffer = '';

  push(delta: string): string[] {
    this.buffer += delta;
    const out: string[] = [];
    // A sentence ends at . ! ? or a newline, followed by whitespace. "Order #56." is fine;
    // decimals like "12.5" have no whitespace after the dot, so they are not split.
    const boundary = /[.!?]+["')\]]?\s+|\n+/g;
    let start = 0;
    for (let m = boundary.exec(this.buffer); m; m = boundary.exec(this.buffer)) {
      const end = m.index + m[0].length;
      const sentence = this.buffer.slice(start, end).trim();
      if (sentence) out.push(sentence);
      start = end;
    }
    this.buffer = this.buffer.slice(start);
    return out;
  }

  flush(): string | null {
    const rest = this.buffer.trim();
    this.buffer = '';
    return rest || null;
  }
}
