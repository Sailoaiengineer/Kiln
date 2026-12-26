// Recently closed editor tabs, newest last. Reopen skips paths that no longer exist.
export function createClosedEditors({ limit = 20 } = {}) {
  const stack = [];
  return {
    remember(path) {
      if (!path) return;
      stack.push(path);
      if (stack.length > limit) stack.shift();
    },
    reopen(exists = () => true) {
      while (stack.length) {
        const path = stack.pop();
        if (exists(path)) return path;
      }
      return null;
    },
    reset() { stack.length = 0; },
  };
}
