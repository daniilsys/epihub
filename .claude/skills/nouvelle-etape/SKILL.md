---
name: nouvelle-etape
description: Démarre une étape de la roadmap de CLAUDE.md : branche, test qui échoue d'abord, code, relecture, PR. À utiliser quand on commence une nouvelle étape ou fonctionnalité d'epihub.
---

# Démarrer une étape de la roadmap

1. Relis l'étape dans la section Roadmap de CLAUDE.md, en particulier son critère "Fait quand", et la section Décisions.
2. Passe en mode plan : fichiers touchés, tests, ordre de travail, cas d'erreur. Attends l'accord avant d'écrire.
3. Crée la branche `feature/<etape>-<nom-court>` depuis `main` à jour (`git fetch && git switch -c ... origin/main`).
4. Écris d'abord les tests qui traduisent le critère "Fait quand". Lance `npm test` et colle la sortie exacte de l'échec.
5. Écris le code minimal pour les faire passer, puis relance `npm test` en entier et colle la sortie.
6. Lance l'agent `relecteur`. Traite ses remarques BLOQUANT et À CORRIGER ; pour celles que tu écartes, écris pourquoi.
7. Commit (Conventional Commits, sans mention d'IA), push de la branche, puis `gh pr create` avec ce corps :
   - Ce qui change (3 lignes max)
   - Critère "Fait quand" et comment le vérifier à la main (commande exacte)
   - Remarques du relecteur : traitées / écartées (avec raison)
   - Ce qui n'est pas testé
8. Ne fusionne pas : Daniil relit le diff et fusionne.
