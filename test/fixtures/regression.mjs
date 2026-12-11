import { createInterface } from 'node:readline';
const mode = process.argv[2];
if (mode === 'secret') process.stderr.write(process.env.FAKE_SECRET + '\n');
for await (const line of createInterface({ input: process.stdin })) {
  const request = JSON.parse(line);
  if (request.id === undefined) continue;
  if (mode === 'closed' && request.method === 'initialize') {
    const fs = await import('node:fs');
    fs.writeFileSync(process.env.PID_FILE, String(process.pid));
    process.stdin.destroy();
    await new Promise(resolve => setTimeout(resolve, 50));
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: request.id, result: { protocolVersion: request.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'fake', version: '1' } } }) + '\n');
    setInterval(() => {}, 1000);
    break;
  }
  if (mode === 'delayed' && request.method === 'tools/list') {
    const fs = await import('node:fs');
    while (!fs.existsSync(process.env.ORDER_DIR + '/fast')) await new Promise(resolve => setTimeout(resolve, 5));
  }
  if (mode === 'secret') {
    if (process.env.ORDER_DIR) (await import('node:fs')).writeFileSync(process.env.ORDER_DIR + '/fast', 'done');
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: request.id, error: { code: -32603, message: process.env.FAKE_SECRET } }) + '\n');
    continue;
  }
  if (mode === 'flood' && request.method === 'tools/list') for (let i = 0; i < 20000; i++) process.stderr.write('fictional log line\n');
  if (mode === 'environment' && (!process.env.PERMITTED || process.env.FORBIDDEN)) process.exit(3);
  const result = request.method === 'initialize' ? { protocolVersion: request.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'fake', version: '1' } } : { tools: [] };
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: request.id, result }) + '\n');
}
