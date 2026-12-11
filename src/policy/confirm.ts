import { createInterface } from 'node:readline';
import type { Readable, Writable } from 'node:stream';
import { stripVTControlCharacters } from 'node:util';

export function confirmTerminal(preview: string, streams: { input: Readable; output: Writable; isTTY: boolean }, signal?: AbortSignal): Promise<boolean> {
  if (!streams.isTTY || signal?.aborted) return Promise.resolve(false);
  const clean = stripVTControlCharacters(preview).replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, '');
  streams.output.write(`${clean}\nConfirmer ? (oui/non) : `);
  return new Promise(resolve => {
    let multipleLines = false;
    const inspectChunk = (chunk: Buffer | string) => {
      const text = chunk.toString();
      const end = text.search(/[\r\n]/);
      if (end !== -1) {
        const terminatorLength = text.slice(end, end + 2) === '\r\n' ? 2 : 1;
        if (text.length > end + terminatorLength) multipleLines = true;
      }
    };
    streams.input.on('data', inspectChunk);
    const rl = createInterface({ input: streams.input, crlfDelay: Infinity });
    let answered = false;
    const onError = () => finish(false);
    const finish = (accepted: boolean) => {
      if (answered) return;
      answered = true;
      signal?.removeEventListener('abort', onError);
      streams.input.removeListener('error', onError);
      streams.input.removeListener('data', inspectChunk);
      rl.close();
      resolve(accepted);
    };
    rl.once('line', line => finish(!streams.input.readableEnded && !multipleLines && /^oui$/i.test(line.trim())));
    rl.once('SIGINT', () => finish(false));
    rl.once('close', () => finish(false));
    streams.input.once('error', onError);
    signal?.addEventListener('abort', onError, { once: true });
    if (signal?.aborted) finish(false);
  });
}
