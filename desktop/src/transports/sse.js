'use strict';

// Streaming UTF-8, CR/LF/CRLF (including split delimiters), comments and multi-line data.
async function* readSSE(body, { signal, maxBytes = 4 * 1024 * 1024 } = {}) {
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let pending = '', event = '', data = [], bytes = 0;
  function* lines(text, final) {
    pending += text;
    let offset = 0;
    for (let i = 0; i < pending.length; i++) {
      if (pending[i] !== '\n' && pending[i] !== '\r') continue;
      if (!final && i === pending.length - 1 && pending[i] === '\r') break;
      const line = pending.slice(offset, i);
      if (pending[i] === '\r' && pending[i + 1] === '\n') i++;
      offset = i + 1;
      if (line === '') {
        if (data.length) yield { event: event || 'message', data: data.join('\n') };
        event = '';
        data = [];
      } else {
        const colon = line.indexOf(':');
        const name = colon < 0 ? line : line.slice(0, colon);
        const value = colon < 0 ? '' : line.slice(colon + 1).replace(/^ /, '');
        if (name === 'data') data.push(value);
        if (name === 'event') event = value;
      }
    }
    pending = pending.slice(offset);
  }
  for await (const chunk of body) {
    signal?.throwIfAborted();
    bytes += chunk.byteLength;
    if (bytes > maxBytes) throw Error('API 响应过大');
    yield* lines(decoder.decode(chunk, { stream: true }), false);
  }
  signal?.throwIfAborted();
  yield* lines(decoder.decode() + '\n\n', true);
}

module.exports = { readSSE };
