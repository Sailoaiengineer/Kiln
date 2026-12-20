// The built-in AI source. The server's AI module talks to it as an Ollama server at http://claude.local (no key, no cost);
// requests become calls to the viewer's own Claude through the artifact 'sample' capability.
export function claudeFetch(realFetch) {
  let samplePromise = null;
  const sampler = () => (samplePromise ??= (window.claude?.use?.('sample') ?? Promise.resolve(null)));
  return async (url, opts = {}) => {
    const u = new URL(String(url));
    if (u.host !== 'claude.local') return realFetch(url, opts);
    if (u.pathname === '/api/tags') return Response.json({ models: [{ name: 'claude' }] });
    if (u.pathname !== '/api/chat') return new Response('{}', { status: 404 });
    const sample = await sampler();
    if (!sample) return Response.json({ error: 'Claude is not available in this view' }, { status: 503 });
    const body = JSON.parse(opts.body);
    // sample() takes user/assistant turns ending on user; the system prompt goes in front of the first user turn.
    const system = body.messages.filter((m) => m.role === 'system').map((m) => m.content).join('\n\n');
    const turns = body.messages.filter((m) => m.role !== 'system').map((m) => ({ role: m.role === 'assistant' ? 'assistant' : 'user', content: String(m.content) }));
    const merged = [];
    for (const t of turns) { const last = merged.at(-1); if (last?.role === t.role) last.content += '\n\n' + t.content; else merged.push({ ...t }); }
    if (!merged.length || merged[0].role !== 'user') merged.unshift({ role: 'user', content: '(start)' });
    if (merged.at(-1).role !== 'user') merged.push({ role: 'user', content: 'Continue.' });
    if (system) merged[0].content = `<instructions>\n${system}\n</instructions>\n\n${merged[0].content}`;
    const line = (o) => new TextEncoder().encode(JSON.stringify(o) + '\n');
    const opt = { modelTier: 'default', cache: false, signal: opts.signal };
    if (!body.stream) {
      try {
        const r = await sample(merged, opt);
        return Response.json({ message: { role: 'assistant', content: r.text }, done: true });
      } catch (e) { return Response.json({ error: e.message }, { status: e.code === 'rate_limited' ? 429 : 502 }); }
    }
    let sent = 0;
    const stream = new ReadableStream({
      async start(c) {
        try {
          const r = await sample(merged, { ...opt, onText: ({ text }) => { if (text.length > sent && text !== 'Thinking...') { c.enqueue(line({ message: { role: 'assistant', content: text.slice(sent) }, done: false })); sent = text.length; } } });
          if (r.text.length > sent) c.enqueue(line({ message: { role: 'assistant', content: r.text.slice(sent) }, done: false }));
          c.enqueue(line({ done: true }));
          c.close();
        } catch (e) { c.enqueue(line({ error: e.message || 'Claude request failed' })); c.close(); }
      },
    });
    return new Response(stream, { status: 200, headers: { 'content-type': 'application/x-ndjson' } });
  };
}
