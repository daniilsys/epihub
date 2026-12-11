# epihub

## Contexte

epihub regroupe dans un seul outil les connecteurs que j'utilise déjà au quotidien à Epitech (planning et inscriptions, intranet, Crous & Go, Teams) et les fait piloter par des agents construits avec le Claude Agent SDK. Public : un étudiant Epitech (moi d'abord) qui veut demander en une phrase "qu'est-ce que j'ai aujourd'hui", "où en est ma moulinette", "commande le menu de demain" au lieu d'ouvrir quatre sites. Les connecteurs existent déjà et sont testés : epihub ne les réécrit pas, il les branche, les encadre et les orchestre.

## Fonctionnalités du MVP

- `epihub doctor` affiche chaque connecteur configuré, s'il démarre, et le nombre d'outils qu'il expose, sans appeler de modèle.
- `epihub ask "<question>"` répond en s'appuyant sur les connecteurs, via un agent principal qui délègue à un sous-agent par domaine (planning, intranet, crous, teams).
- Toute action qui écrit (inscription, lancement de moulinette, commande) est montrée en dry run puis exécutée seulement après un "oui" tapé dans le terminal ; un paiement est refusé sauf option explicite.
- `epihub brief` produit le point du jour : événements du jour, derniers résultats de moulinette, menu Crous, messages Teams non lus.

## Non-objectifs

Ne pas les proposer sans qu'on le demande.

- Pas de réécriture des connecteurs existants (epiplan, my-epitech-mcp, crousandgo-mcp) : on les lance tels quels comme serveurs MCP.
- Pas d'interface graphique ni de serveur web : ligne de commande seulement.
- Pas de gestion des connexions (login Microsoft, Izly, Crous) : chaque connecteur garde la sienne, epihub ne voit jamais un mot de passe ni un jeton.
- Pas d'envoi de message Teams, pas de marquage "lu" : le connecteur Teams est en lecture seule.
- Pas d'appel direct à l'API Claude (`@anthropic-ai/sdk`, `fetch` vers api.anthropic.com) : le seul branchement modèle est le Claude Agent SDK.
- Pas de multi-utilisateur, pas de comptes : un seul étudiant, sa machine.

## Contraintes techniques

- Langage : TypeScript strict, Node 22 ou plus, modules ESM.
- Agents : `@anthropic-ai/claude-agent-sdk` (`query()`, `mcpServers`, `agents`, `canUseTool`, `createSdkMcpServer`). Vérifier les signatures dans `node_modules/@anthropic-ai/claude-agent-sdk/*.d.ts`, ne pas les deviner. L'agent epihub n'a aucun outil intégré de Claude Code (pas de Bash, Write, Edit, WebFetch) : seulement les outils MCP des connecteurs.
- Bibliothèques autorisées : le SDK ci-dessus, `@modelcontextprotocol/sdk` (client MCP pour `doctor`), `zod`, `vitest`. Toute autre dépendance : demander avant.
- Données : configuration dans `~/.config/epihub/config.json` (chemins et commandes des connecteurs, rien de secret). Rien d'écrit dans le dépôt à l'exécution.
- Lancer l'app : `npx epihub <commande>` (ou `npm run dev -- <commande>`).
- Lancer les tests : `npm test` (vitest, doit passer avant toute PR). Les tests n'appellent jamais de modèle ni de vrai service : le SDK est derrière une interface simulée, les connecteurs sont de faux serveurs MCP dans `test/fixtures/`.

## Style

- Code, noms et commentaires en anglais ; messages à l'utilisateur en français.
- Typographie : pas de tiret cadratin, pas d'émoji, guillemets droits.
- Erreurs : jamais d'échec silencieux. Un connecteur qui ne démarre pas est signalé avec son nom et la raison, les autres continuent.
- Petits modules purs et testables (`policy`, `config`, `registry`) ; les effets de bord (processus, terminal, SDK) restent aux bords.

## Workflow

- Branche `main` protégée : jamais de commit ni de push direct. Une branche par changement (`feature/...`, `fix/...`).
- Commits au format Conventional Commits (`feat: ...`, `fix: ...`, `test: ...`), au nom de Daniil, sans mention d'IA.
- Pour chaque changement : un test qui échoue d'abord (montrer la sortie), puis le code, puis `npm test` en entier.
- Mode plan avant tout changement de structure.
- Seul l'humain fusionne dans `main`, après relecture du diff.
- Priorités : 1. des tests rouges sur `main` se réparent avant tout ; 2. l'étape en cours de la roadmap ; 3. le reste.

## Outils : quand les utiliser

- Après toute modification de code, avant la PR : lancer l'agent `relecteur` et traiter ses remarques (ou expliquer le refus dans la PR).
- Pour démarrer une étape de la roadmap : skill `nouvelle-etape`.
- Hook `garde-git` (PreToolUse sur Bash) : bloque push vers `main`, push forcé, merge dans `main`, lecture de `.env` et des fichiers de `~/.config/*/` qui contiennent des jetons.
- Une consigne donnée deux fois dans la conversation est écrite ici, section Décisions, avec sa date.

## Garde-fous

- Ne jamais lire, afficher ni commiter un `.env`, un `session.json`, un `tokens.json` ou un jeton. Les connecteurs les gèrent eux-mêmes.
- Ne jamais lancer `git push --force`, ni fusionner dans `main`.
- Aucune action réelle sur un compte (inscription, commande, paiement, moulinette) pendant le développement : dry run seulement, sauf demande explicite de Daniil.
- Pas de données personnelles réelles (noms, logins, notes, messages Teams) dans les tests, les fixtures ou les logs collés : données fictives.
- Demander avant d'installer une dépendance.

## Roadmap

### Étape 1 : socle et `doctor`
- Objectif : charger la config, démarrer chaque connecteur MCP et lister ses outils.
- Livrables : `src/config.ts`, `src/registry.ts`, `src/cli.ts`, faux serveur MCP dans `test/fixtures/`.
- Fait quand : `npm test` passe et `npx epihub doctor --config test/fixtures/config.json` affiche les deux faux connecteurs avec leur nombre d'outils, et un troisième en erreur avec sa raison.

### Étape 2 : politique des outils
- Objectif : décider pour chaque appel d'outil : autorisé, à confirmer, refusé.
- Livrables : `src/policy.ts` (pur), branché sur `canUseTool`.
- Fait quand : les tests montrent qu'un outil de lecture passe, qu'une écriture demande confirmation après dry run, qu'un paiement est refusé sans `--allow-pay`, qu'un outil inconnu ou intégré (Bash, Write) est refusé.

### Étape 3 : agent `ask` et sous-agents
- Objectif : `epihub ask` lance `query()` avec les connecteurs, un sous-agent par domaine et la politique.
- Livrables : `src/agent.ts`, `src/agents/*.ts`.
- Fait quand : un test sur un SDK simulé vérifie les options passées (aucun outil intégré, `mcpServers`, chaque sous-agent limité aux outils de son connecteur) ; démonstration : `npx epihub ask "qu'est-ce que j'ai demain ?"` répond avec le vrai planning.

### Étape 4 : connecteur Teams en lecture seule
- Objectif : porter le connecteur Teams de Sergey en serveur MCP interne (`createSdkMcpServer`) : non lus, conversations, messages.
- Livrables : `src/connectors/teams/`, fixtures `chatsvc` fictives.
- Fait quand : les tests sur fixtures montrent la détection des non-lus (MP et canaux), le HTML nettoyé, et uniquement des requêtes GET.

### Étape 5 : `brief`
- Objectif : le point du jour en une commande.
- Livrables : `src/brief.ts`.
- Fait quand : un test avec faux connecteurs vérifie les quatre sections et qu'une section en échec n'empêche pas les autres ; démonstration sur les vrais connecteurs.

## Décisions prises en route

- 11/12 : <à remplir au fil de l'eau>
