#!/usr/bin/env node
/**
 * Tiny OpenAI-compatible mock upstream used to test Kelivo WebUI without an API key.
 *   node tools/mock-upstream.mjs        → http://127.0.0.1:4999/v1
 */
import http from 'node:http';

const PORT = Number(process.env.MOCK_PORT || 4999);

const REPLY = `Here is a quick comparison of common sorting algorithms.

| Algorithm | Average case | Worst case | Space |
| --- | --- | --- | --- |
| Quicksort | O(n log n) | O(n²) | O(log n) |
| Merge sort | O(n log n) | O(n log n) | O(n) |
| Heap sort | O(n log n) | O(n log n) | O(1) |

**Quicksort** splits the array around a pivot, then recurses on the two partitions:

\`\`\`python
def quicksort(arr):
    if len(arr) <= 1:
        return arr
    pivot = arr[len(arr) // 2]
    left = [x for x in arr if x < pivot]
    mid = [x for x in arr if x == pivot]
    right = [x for x in arr if x > pivot]
    return quicksort(left) + mid + quicksort(right)
\`\`\`

For most general-purpose workloads, a hybrid of quicksort and insertion sort (like Timsort or introsort) performs best.`;

function chunks() {
  const out = [];
  const reasoning = 'The user wants a comparison of sorting algorithms. Let me structure it: a table of complexities, then a short Python quicksort, then a practical recommendation.';
  for (let i = 0; i < reasoning.length; i += 6) out.push({ reasoning: reasoning.slice(i, i + 6) });
  for (let i = 0; i < REPLY.length; i += 5) out.push({ content: REPLY.slice(i, i + 5) });
  return out;
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://localhost');

  if (req.method === 'GET' && url.pathname === '/v1/models') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ object: 'list', data: [{ id: 'kelivo-demo' }, { id: 'kelivo-demo-mini' }] }));
    return;
  }

  if (req.method === 'POST' && url.pathname === '/v1/chat/completions') {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      let payload = {};
      try {
        payload = JSON.parse(body || '{}');
      } catch {
        /* ignore */
      }
      const last = (payload.messages || []).slice(-1)[0] || {};
      const userText = String(last.content || '');
      const replyText = userText && !/sort|quicksort/i.test(userText)
        ? `This is a local mock reply. I received: "${userText.slice(0, 120)}".\n\n- Streaming works\n- Markdown works\n- Storage works\n\n\`\`\`js\nconsole.log("hello from the mock upstream");\n\`\`\``
        : REPLY;
      const list = [];
      const reasoning = 'Thinking about the request step by step…';
      for (let i = 0; i < reasoning.length; i += 8) list.push({ reasoning_content: reasoning.slice(i, i + 8) });
      for (let i = 0; i < replyText.length; i += 6) list.push({ content: replyText.slice(i, i + 6) });

      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive',
      });
      let i = 0;
      const timer = setInterval(() => {
        if (i >= list.length) {
          clearInterval(timer);
          res.write(
            `data: ${JSON.stringify({
              id: 'chatcmpl-mock',
              object: 'chat.completion.chunk',
              model: payload.model || 'kelivo-demo',
              choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
              usage: { prompt_tokens: 24, completion_tokens: 182, total_tokens: 206 },
            })}\n\n`
          );
          res.write('data: [DONE]\n\n');
          res.end();
          return;
        }
        const item = list[i++];
        const delta = {};
        if (item.content) delta.content = item.content;
        if (item.reasoning_content) delta.reasoning_content = item.reasoning_content;
        res.write(
          `data: ${JSON.stringify({
            id: 'chatcmpl-mock',
            object: 'chat.completion.chunk',
            model: payload.model || 'kelivo-demo',
            choices: [{ index: 0, delta, finish_reason: null }],
          })}\n\n`
        );
      }, 18);
      res.on('close', () => {
        clearInterval(timer);
      });
    });
    return;
  }

  res.writeHead(404, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ error: { message: 'Not found' } }));
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`Mock OpenAI upstream → http://127.0.0.1:${PORT}/v1`);
});
