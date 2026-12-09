/**
 * Represents a line from the token stream with utility methods for matching.
 */
type MatchResult = {
  text: string | null;
  sourceText: string | null;
  match(re: RegExp): RegExpMatchArray | null;
  isEmpty(): boolean;
  isEOS(): boolean;
};

/**
 * A line-based token stream for parsing markdown text.
 * Splits text into lines and provides methods to peek and consume lines.
 */
export class TokenStream {
  private readonly lines: Array<{ text: string; sourceText: string; offset: number }>;
  private ptr = 0;

  /**
   * Creates a new TokenStream from the given text.
   * @param source - The original text to split into lines
   * @param transform - Optional transformation for the text used in matching
   */
  constructor(
    private readonly source: string,
    transform?: (line: string) => string
  ) {
    let offset = 0;
    this.lines = source.split(/[\n\r]/).map(sourceText => {
      const line = { text: transform?.(sourceText) ?? sourceText, sourceText, offset };
      offset += sourceText.length + 1;
      return line;
    });
  }

  /**
   * Peeks at a line without consuming it.
   * @param i - Line offset from current position (0 = current line)
   * @returns MatchResult object with line text and utility methods
   */
  peek(i = 0): MatchResult {
    const line = this.lines[this.ptr + i];
    const text = line?.text ?? null;

    return {
      text,
      sourceText: line?.sourceText ?? null,
      match: (re: RegExp) => text?.match(re) ?? null,
      isEmpty: () => text === null || text.trim() === '',
      isEOS: () => text === null
    };
  }

  /**
   * Checks if the stream has reached the end.
   * @returns True if at end of stream
   */
  isEOS(): boolean {
    return this.ptr >= this.lines.length;
  }

  /**
   * Consumes and returns a line, advancing the stream position.
   * @param i - Line offset to consume relative to current position
   * @returns MatchResult for the consumed line
   */
  consume(i = 0): MatchResult {
    const result = this.peek(i);
    this.ptr += 1 + i;
    return result;
  }

  /**
   * Returns the current line number (0-based).
   * @returns Current line number
   */
  line(): number {
    return this.ptr;
  }

  /** Returns the original source from the start of the given line. */
  sourceFrom(line: number): string {
    return this.source.slice(this.lines[line]?.offset ?? this.source.length);
  }
}
