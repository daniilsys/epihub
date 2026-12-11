#!/usr/bin/env node
// epihub command line entry point. Node runs this TypeScript file directly (type stripping).

export const USAGE = `Usage : epihub <commande> [options]

Commandes :
  doctor            état des connecteurs (sans modèle)
  ask "<question>"  poser une question à l'agent
  brief             le point du jour (sans modèle)

Options :
  --config <fichier>  config à utiliser (défaut : ~/.config/epihub/config.json)
  --allow-pay         autorise à demander confirmation pour un paiement`;

import { generateBrief } from './brief.ts';
import { configDirectory, defaultConfigPath, formatConfigError, loadConfig } from './config.ts';
import { diagnose, sanitize } from './registry.ts';
import { ask } from './agent.ts';

export async function main(argv: string[]): Promise<number> {
  const [command] = argv;
  if (!command || command === "--help" || command === "-h") {
    console.log(USAGE);
    return 0;
  }
  if (command === "doctor") {
    let path = defaultConfigPath();
    for (let i = 1; i < argv.length; i++) {
      const arg = argv[i];
      if (arg === '--config') {
        const value = argv[++i];
        if (!value || value.startsWith('-')) { console.error('Option --config : fichier manquant'); return 1; }
        path = value;
      } else { console.error(`Option inconnue : ${sanitize(arg ?? '')}`); return 2; }
    }
    try {
      const config = await loadConfig(path);
      const testTimeout = process.env.EPIHUB_TEST_TIMEOUT_MS;
      const timeout = testTimeout && /^[1-9][0-9]*$/.test(testTimeout) ? Number(testTimeout) : undefined;
      const results = await diagnose(config, configDirectory(path), timeout && Number.isSafeInteger(timeout) ? timeout : undefined);
      for (const result of results) {
        const name = sanitize(result.name);
        if (result.error !== undefined) console.error(`${name} : erreur : ${result.error}`);
        else console.log(`${name} : ${result.count} outils`);
      }
      return results.some(result => result.error !== undefined) ? 1 : 0;
    } catch (error) { console.error(`Configuration : erreur : ${formatConfigError(error)}`); return 1; }
  }
  if (command === "brief") {
    let path = defaultConfigPath();
    for (let i = 1; i < argv.length; i++) {
      const arg = argv[i];
      if (arg === '--config') {
        const value = argv[++i];
        if (!value || value.startsWith('-')) { console.error('Option --config : fichier manquant'); return 1; }
        path = value;
      } else { console.error(`Option inconnue : ${sanitize(arg ?? '')}`); return 2; }
    }
    try {
      const config = await loadConfig(path);
      const testTimeout = process.env.EPIHUB_TEST_TIMEOUT_MS;
      const timeout = testTimeout && /^[1-9][0-9]*$/.test(testTimeout) ? Number(testTimeout) : undefined;
      const result = await generateBrief(config, configDirectory(path), {
        timeoutMs: timeout && Number.isSafeInteger(timeout) ? timeout : undefined,
      });
      console.log(result.output);
      return result.hasUnavailable ? 1 : 0;
    } catch (error) { console.error(`Configuration : erreur : ${formatConfigError(error)}`); return 1; }
  }
  if (command === 'ask') return ask(argv.slice(1));
  console.error(`Commande inconnue : ${command}\n\n${USAGE}`);
  return 2;
}

if (import.meta.url === `file://${process.argv[1]}` || process.argv[1]?.endsWith("/epihub")) {
  main(process.argv.slice(2)).then((code) => { process.exitCode = code; });
}
