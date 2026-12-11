import { createInterface } from 'node:readline';
import type { Readable, Writable } from 'node:stream';
import { stripVTControlCharacters } from 'node:util';

export function confirmTerminal(preview: string, streams: { input: Readable; output: Writable; isTTY: boolean }): Promise<boolean> {
  if (!streams.isTTY) return Promise.resolve(false);
  const clean = stripVTControlCharacters(preview).replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, '');
  streams.output.write(`${clean}\nConfirmer ? (oui/non) : `);
  return new Promise(resolve => {
    const rl = createInterface({ input: streams.input, crlfDelay: Infinity });
    let answered = false;
    const onError = () => finish(false);
    const finish = (accepted: boolean) => { if (!answered) { answered = true; streams.input.removeListener('error', onError); rl.close(); resolve(accepted); } };
    rl.once('line', line => finish(!streams.input.readableEnded && /^(oui|o)$/i.test(line.trim())));
    rl.once('SIGINT', () => finish(false));
    rl.once('close', () => finish(false));
    streams.input.once('error', onError);
  });
}
