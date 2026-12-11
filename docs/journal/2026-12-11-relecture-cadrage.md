# Relecture du cadrage (11/12, avant la première ligne de code)

Prompt : relire CLAUDE.md, lister contradictions, trous, critères "fait quand" faibles et questions, sans rien coder. Relecteur : agent neuf (GPT-6.2 Sol, contexte vierge, lecture seule).

## Ce qui a fait corriger le cadrage

| Remarque du relecteur | Correction dans CLAUDE.md |
|---|---|
| "Le SDK délègue via l'outil intégré `Agent`. L'interdiction de tout outil intégré empêche l'architecture prévue." | Un seul agent, pas de sous-agents (décision de Daniil le même jour), donc aucun outil intégré du tout. |
| "Si `allowedTools` sert à limiter les outils visibles, il peut auto-approuver des appels avant `canUseTool`." | Règle : visibilité et autorisation séparées, `allowedTools` n'auto-approuve jamais un outil MCP. |
| "Que valide exactement le oui ?" | Aperçu des arguments exacts, oui valable pour cet appel seulement, refus hors terminal interactif, pas de relance d'une écriture incertaine. |
| "Si le portage MSAL s'exécute dans le processus epihub, ce processus manipule un jeton." | Teams devient un serveur MCP séparé (`epihub-teams-mcp`). |
| "Étape 2 : une politique pure peut passer alors qu'une écriture s'exécute avant le oui." | Critère réécrit avec un faux MCP qui compte ses appels (0 avant oui, 0 après non/EOF, 1 après oui). |
| "Étape 5 : quatre titres vides suffisent au test actuel." | Critère réécrit : valeurs, date fixée, sections "non configuré" et "indisponible". |
| Données envoyées au modèle non encadrées. | `brief` assemblé sans modèle ; résultats des connecteurs traités comme des données, pas des instructions. |

## Écarté
- "`ANTHROPIC_API_KEY` fournie par l'environnement" : on garde la connexion du Claude Code installé (choix de Daniil : le SDK est le seul branchement, pas l'API). La clé reste possible si elle est dans l'environnement.
- "Haiku pour les sous-agents" : sans objet, plus de sous-agents.
