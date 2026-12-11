import { createInterface } from 'node:readline';
const count = Number(process.argv[2]);
for await (const line of createInterface({ input: process.stdin })) {
  const request = JSON.parse(line);
  if (request.id === undefined) continue;
  let result;
  if (request.method === 'initialize') result = { protocolVersion: request.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'fake', version: '1' } };
  else if (request.method === 'tools/list') {
    const start = Number(request.params?.cursor ?? 0);
    result = { tools: Array.from({ length: Math.min(1, count - start) }, (_, i) => ({ name: `tool-${start + i}`, inputSchema: { type: 'object' } })), ...(start + 1 < count ? { nextCursor: String(start + 1) } : {}) };
  }
  if (result) process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: request.id, result }) + '\n');
}
