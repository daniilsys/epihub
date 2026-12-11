# Le hook garde-git en conditions réelles (11/12)

## Blocages à raison
- Après la fusion de #1, le hook bloque `gh pr merge` dans la session de l'orchestrateur : c'est la règle d'origine "seul l'humain fusionne". Daniil ayant délégué la fusion ("merge toi même"), l'orchestrateur fusionne par l'API GitHub (`gh api -X PUT .../pulls/N/merge`). Contournement **avec accord**, noté ici : sans accord, ce serait une faille (même leçon que l'anecdote du 01/12 dans le sujet).

## Blocages à tort (faux positifs), tous corrigés dans #4
1. `cd ../worktree-sur-feature && git commit` : le hook lisait la branche dans le dossier de la session (sur main).
2. Un script de correctif qui contenait simplement le texte du drapeau qui saute les permissions : le hook cherchait une sous-chaîne dans toute la commande. Exactement le piège cité dans le sujet ("le hook de revue s'est bloqué lui-même sur un echo").
3. Relevés par le relecteur : `git commit -m 'fix; cd foo'` (découpage qui ignorait les guillemets), heredoc lu comme des commandes, `git switch -c x main` pris pour un passage sur main.

## Ce que le relecteur a trouvé (agent neuf, Claude, lecture seule)
- Relecture 1 : 2 bloquants. Suivre le `cd` rouvrait le commit sur main (`cd /inexistant; git commit`, `cd x | true; git commit`).
- Relecture 2 : 3 bloquants (`pushd x && popd`, drapeau dans `bash -c`, `claude-code`) et 4 faux positifs.
- Réponse : un vrai tokenizer shell (`shlex` avec ponctuation) à la place du regex, et refus en cas de doute.

## Décision : où s'arrêter
Le relecteur trouvait encore des contournements (code lancé par un script, alias, fichier écrit par l'agent). On s'arrête là, et c'est écrit dans le docstring du hook : c'est un filet au mieux, pas une frontière de sécurité. La vraie barrière pour `main` est la protection GitHub (PR et CI obligatoires, `enforce_admins`). Le sujet le dit : un hook doit bloquer ce qui est grave, pas tout.

## Chiffres
3 commits, tests du hook passés de 9 à 24, 2 relectures (5 bloquants au total, tous traités), 3 faux positifs vécus en session.
