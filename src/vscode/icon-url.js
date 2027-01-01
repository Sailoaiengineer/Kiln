// A CSS url() for an address that is already encoded once (workbench.js builds it). Nothing is encoded again:
// only the characters that would end or break a quoted CSS string are replaced. Quotes, backslashes, parentheses,
// angle brackets and white space never belong raw in an encoded address, so %-escaping them keeps its meaning.
// The caller still HTML-escapes the result for the attribute it goes in (that turns & into &amp;, which the parser undoes).
export const cssUrl = (url) => `url('${String(url ?? '').replace(/['"\\()\s<>]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0'))}')`;
