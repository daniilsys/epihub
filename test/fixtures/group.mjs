import { spawn } from 'node:child_process';
import { writeFileSync, existsSync } from 'node:fs';
import { createInterface } from 'node:readline';
const mode = process.argv[2];
const dir = process.env.GROUP_DIR;
const child = spawn(process.execPath, ['-e', `const fs=require('fs'); process.on('SIGTERM',()=>fs.writeFileSync(process.env.GROUP_DIR+'/term','yes')); fs.writeFileSync(process.env.GROUP_DIR+'/ready', String(process.pid)); setInterval(()=>{},1000);`], { stdio: 'ignore', env: process.env });
writeFileSync(dir + '/leader', String(process.pid));
while (!existsSync(dir + '/ready')) await new Promise(resolve => setTimeout(resolve, 5));
if (mode === 'leader-exit') process.exit(3);
if (mode === 'protocol') { process.stdout.write('broken protocol\n'); setInterval(() => {}, 1000); }
else if (mode === 'hang') { process.on('SIGTERM', () => {}); setInterval(() => {}, 1000); }
else for await (const line of createInterface({ input: process.stdin })) {
  const request = JSON.parse(line);
  if (request.id === undefined) continue;
  const result = request.method === 'initialize' ? { protocolVersion: request.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'fake', version: '1' } } : { tools: [] };
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: request.id, result }) + '\n');
}
