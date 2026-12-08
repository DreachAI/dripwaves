export type SearchRow = { tenant: string; status: string; title: string; tags: readonly string[] };
export type Predicate = (row: SearchRow) => boolean;
type Token = { kind: "word" | "string" | "symbol" | "eof"; text: string; position: number };
const escapes = new Map([["\\", "\\"], ['"', '"'], ["n", "\n"], ["t", "\t"]]);
const fields = {
  status: { operator: "=", match: (row: SearchRow, text: string) => row.status === text },
  tag: { operator: "=", match: (row: SearchRow, text: string) => row.tags.includes(text) },
  title: { operator: "~", match: (row: SearchRow, text: string) => row.title.includes(text) },
};
const fail = (code: string, position: number): never => { throw new SyntaxError(`${code}:${position}`); };

function tokenize(input: string): Token[] {
  const tokens: Token[] = [];
  const words = /[A-Za-z][A-Za-z0-9_]*/y;
  for (let i = 0; i < input.length;) {
    const position = i;
    const ch = input.charAt(i++);
    if (/\s/u.test(ch)) continue;
    if ("()=~".includes(ch)) {
      tokens.push({ kind: "symbol", text: ch, position });
      continue;
    }
    if (ch === '"') {
      let text = "";
      while (i < input.length && input.charAt(i) !== '"') {
        const c = input.charAt(i++);
        if (c === "\\") {
          const escaped = escapes.get(input.charAt(i));
          if (escaped === undefined) fail("ESCAPE", i - 1);
          text += escaped;
          i++;
        } else {
          text += c;
        }
      }
      if (i === input.length) fail("QUOTE", position);
      i++;
      tokens.push({ kind: "string", text, position });
      continue;
    }
    words.lastIndex = position;
    const word = words.exec(input);
    if (!word) return fail("CHAR", position);
    tokens.push({ kind: "word", text: word[0], position });
    i = words.lastIndex;
  }
  tokens.push({ kind: "eof", text: "", position: input.length });
  return tokens;
}

function isField(key: string): key is keyof typeof fields {
  return Object.hasOwn(fields, key);
}
export function compileFilter(tenant: string, input: string): Predicate {
  const tokens = tokenize(input);
  let cursor = 0;
  const peek = (): Token => tokens[cursor] ?? fail("TRAILING", input.length);
  function eat(kind: Token["kind"], text: string): boolean {
    const token = peek();
    if (token.kind !== kind || token.text !== text) return false;
    cursor++;
    return true;
  }
  function term(): Predicate {
    if (eat("word", "NOT")) {
      const predicate = term();
      return row => !predicate(row);
    }
    if (eat("symbol", "(")) {
      const predicate = disjunction();
      if (!eat("symbol", ")")) fail("PAREN", peek().position);
      return predicate;
    }
    const field = peek();
    if (field.kind !== "word" || !isField(field.text)) return fail("FIELD", field.position);
    const rule = fields[field.text];
    cursor++;
    if (!eat("symbol", rule.operator)) fail("OP", peek().position);
    const value = peek();
    if (value.kind !== "string") fail("VALUE", value.position);
    cursor++;
    return row => rule.match(row, value.text);
  }
  function conjunction(): Predicate {
    const tests = [term()];
    while (eat("word", "AND")) tests.push(term());
    return row => tests.every(test => test(row));
  }
  function disjunction(): Predicate {
    const tests = [conjunction()];
    while (eat("word", "OR")) tests.push(conjunction());
    return row => tests.some(test => test(row));
  }
  const matches = disjunction();
  if (peek().kind !== "eof") fail("TRAILING", peek().position);
  return row => row.tenant === tenant && matches(row);
}
