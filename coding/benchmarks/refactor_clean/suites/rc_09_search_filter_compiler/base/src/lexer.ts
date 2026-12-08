import { fail } from "./model.ts";
import type { Token } from "./model.ts";

class QuoteConsumer {
  read(source: string, start: number): { value: string; next: number } {
    let value = "";
    for (let i = start + 1; i < source.length; i++) {
      const ch = source.charAt(i);
      if (ch === '"') {
        return { value: value, next: i + 1 };
      }
      if (ch === "\\") {
        const next = source.charAt(i + 1);
        if (next === "\\") {
          value = value + "\\";
        } else if (next === '"') {
          value = value + '"';
        } else if (next === "n") {
          value = value + "\n";
        } else if (next === "t") {
          value = value + "\t";
        } else {
          fail("ESCAPE", i);
        }
        i++;
      } else {
        value = value + ch;
      }
    }
    return fail("QUOTE", start);
  }
}
export class Lexer {
  private readonly quotes = new QuoteConsumer();

  tokenize(source: string): Token[] {
    let position = 0;
    const result: Token[] = [];
    while (position < source.length) {
      const ch = source.charAt(position);
      if (/\s/u.test(ch)) {
        position++;
      } else if (ch === '"') {
        const output = this.quotes.read(source, position);
        result.push({ position: position, kind: "string", text: output.value });
        position = output.next;
      } else if ("()=~".includes(ch)) {
        result.push({ position: position, kind: "symbol", text: ch });
        position++;
      } else if (/[A-Za-z]/.test(ch)) {
        let end = position + 1;
        while (end < source.length && /[A-Za-z0-9_]/.test(source.charAt(end))) {
          end++;
        }
        const word = source.slice(position, end);
        result.push({ position: position, kind: "word", text: word });
        position = end;
      } else {
        fail("CHAR", position);
      }
    }
    result.push({ position: position, kind: "eof", text: "" });
    return result;
  }
}
