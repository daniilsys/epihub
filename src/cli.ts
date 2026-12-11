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

export async function main(argv: string[]): Promise<number> {
  const [command] = argv;
  if (!command || command === "--help" || command === "-h") {
    console.log(USAGE);
    return 0;
  }
  console.error(`Commande inconnue : ${command}\n\n${USAGE}`);
  return 2;
}

if (import.meta.url === `file://${process.argv[1]}` || process.argv[1]?.endsWith("/epihub")) {
  main(process.argv.slice(2)).then((code) => process.exit(code));
}
