import type { Node, Predicate, SearchRow } from "./model.ts";

class BooleanVisitor {
  and(a: Predicate, b: Predicate): Predicate {
    return (row: SearchRow) => {
      const left = a(row);
      if (!left) {
        return false;
      }
      return b(row);
    };
  }
  or(a: Predicate, b: Predicate): Predicate {
    return (row: SearchRow) => {
      const left = a(row);
      if (left) {
        return true;
      }
      return b(row);
    };
  }
}
class NegationVisitor {
  invert(predicate: Predicate): Predicate {
    return (row: SearchRow) => {
      const intermediate = predicate(row);
      return !intermediate;
    };
  }
}
class ExactVisitor {
  from(field: "status" | "tag", text: string): Predicate {
    if (field === "status") {
      return row => row.status === text;
    }
    return row => row.tags.includes(text);
  }
}
class ContainsVisitor {
  from(needle: string): Predicate {
    return (row: SearchRow) => {
      const index = row.title.indexOf(needle);
      return index >= 0;
    };
  }
}
export class VisitorAdapter {
  private readonly boolean = new BooleanVisitor();
  private readonly negation = new NegationVisitor();
  private readonly exact = new ExactVisitor();
  private readonly contains = new ContainsVisitor();

  convert(node: Node): Predicate {
    switch (node.kind) {
      case "AND":
        return this.boolean.and(this.convert(node.left), this.convert(node.right));
      case "OR":
        return this.boolean.or(this.convert(node.left), this.convert(node.right));
      case "NOT":
        return this.negation.invert(this.convert(node.child));
      case "exact":
        return this.exact.from(node.field, node.value);
      case "contains":
        return this.contains.from(node.value);
    }
  }
}
