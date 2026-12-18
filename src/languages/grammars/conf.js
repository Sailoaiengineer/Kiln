// Brackets, auto-closing and surrounding pairs shared by the custom grammars.
export const conf = ({ line, block, quotes = ['"'] } = {}) => {
  const pairs = [['(', ')'], ['[', ']'], ['{', '}'], ...quotes.map((q) => [q, q])];
  return {
    comments: { ...(line && { lineComment: line }), ...(block && { blockComment: block }) },
    brackets: pairs.slice(0, 3),
    autoClosingPairs: pairs.map(([open, close]) => ({ open, close })),
    surroundingPairs: pairs.map(([open, close]) => ({ open, close })),
  };
};
