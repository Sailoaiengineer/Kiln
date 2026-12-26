// Editor location history for Go Back / Go Forward. Locations are { path, line, column }.
export function createNavHistory({ limit = 50 } = {}) {
  const stack = [];
  let index = -1;
  const same = (a, b) => a && b && a.path === b.path && a.line === b.line && a.column === b.column;
  return {
    record(loc) {
      if (!loc?.path) return;
      const next = { path: loc.path, line: loc.line || 1, column: loc.column || 1 };
      if (same(stack[index], next)) return;
      stack.splice(index + 1);
      stack.push(next);
      if (stack.length > limit) stack.shift();
      index = stack.length - 1;
    },
    back() {
      if (index <= 0) return null;
      index -= 1;
      return stack[index];
    },
    forward() {
      if (index < 0 || index >= stack.length - 1) return null;
      index += 1;
      return stack[index];
    },
    reset() { stack.length = 0; index = -1; },
    get current() { return stack[index] ?? null; },
  };
}
