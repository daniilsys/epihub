#!/usr/bin/env bash
set -euo pipefail

ROOT=$(cd "$(dirname "$0")" && pwd -P)
DATA=${XDG_DATA_HOME:-"$HOME/.local/share"}/epihub
CONFIG=${XDG_CONFIG_HOME:-"$HOME/.config"}/epihub
NPM=${EPIHUB_NPM:-npm}
PYTHON=${EPIHUB_PYTHON:-python3}
DRY=0
ONLY=
SKIP=
EX_EPIPLAN=
EX_MY=
EX_CROUS=
usage() { echo 'Usage : ./install.sh [--dry-run] [--only noms] [--skip noms] [--existing nom=chemin]'; echo 'Noms : epiplan,my-epitech-mcp,crousandgo-mcp,teams,style'; }
while [ "$#" -gt 0 ]; do
  case "$1" in
    -h|--help) usage; exit 0 ;;
    --dry-run) DRY=1; shift ;;
    --only|--skip|--existing)
      [ "$#" -ge 2 ] || { echo "Option $1 : valeur manquante" >&2; exit 1; }
      case "$1" in
        --only) ONLY=$2 ;;
        --skip) SKIP=$2 ;;
        --existing) case "$2" in
          epiplan=*) EX_EPIPLAN=${2#*=} ;;
          my-epitech-mcp=*) EX_MY=${2#*=} ;;
          crousandgo-mcp=*) EX_CROUS=${2#*=} ;;
          *) echo "Connecteur inconnu : $2" >&2; exit 1 ;;
        esac ;;
      esac; shift 2 ;;
    *) echo "Option inconnue : $1" >&2; exit 1 ;;
  esac
done
selected() {
  case ",$ONLY," in *",$1,"*) ;; *) [ -z "$ONLY" ] || return 1 ;; esac
  case ",$SKIP," in *",$1,"*) return 1 ;; esac
  return 0
}
validate_list() (
  set -f
  IFS=,
  for name in $1; do case "$name" in epiplan|my-epitech-mcp|crousandgo-mcp|teams|style) ;; *) echo "Connecteur inconnu : $name" >&2; exit 1 ;; esac; done
)
validate_list "$ONLY"
validate_list "$SKIP"
valid_connector() {
  case "$1" in
    epiplan) [ -f "$2/.venv/bin/python" ] && [ -f "$2/server.py" ] ;;
    my-epitech-mcp) [ -f "$2/src/server.ts" ] ;;
    crousandgo-mcp) [ -f "$2/.venv/bin/crousandgo-mcp" ] ;;
  esac
}
# Resolve symlink chains without relying on readlink -f, which macOS lacks.
resolve_link() {
  local path=$1 target count=0
  while [ -L "$path" ]; do
    count=$((count + 1)); [ "$count" -le 40 ] || return 1
    target=$(readlink "$path")
    case "$target" in /*) path=$target ;; *) path=$(dirname "$path")/$target ;; esac
  done
  [ -e "$path" ] || return 1
  printf '%s/%s\n' "$(cd "$(dirname "$path")" && pwd -P)" "$(basename "$path")"
}
detect_root() {
  local executable=$1 name=$2 root
  executable=$(command -v "$executable" 2>/dev/null) || return 1
  executable=$(resolve_link "$executable") || return 1
  root=$(dirname "$executable")
  while [ "$root" != / ]; do
    if [ -d "$root/.git" ] || [ -f "$root/.git" ]; then
      if valid_connector "$name" "$root"; then printf '%s\n' "$root"; return 0; fi
      echo "$name : détection ignorée, installation incomplète dans $root." >&2
    fi
    root=$(dirname "$root")
  done
  return 1
}
[ -n "$EX_EPIPLAN" ] || EX_EPIPLAN=$(detect_root epiplan epiplan || true)
[ -n "$EX_MY" ] || EX_MY=$(detect_root my-epitech-mcp my-epitech-mcp || detect_root my-epitech my-epitech-mcp || true)
[ -n "$EX_CROUS" ] || EX_CROUS=$(detect_root crousandgo crousandgo-mcp || true)
normalize_existing() {
  local name=$1 dir=$2
  [ -d "$dir" ] && valid_connector "$name" "$dir" || { echo "$name : installation existante incomplète ou introuvable : $dir" >&2; return 1; }
  (cd "$dir" && pwd -P)
}
[ -z "$EX_EPIPLAN" ] || EX_EPIPLAN=$(normalize_existing epiplan "$EX_EPIPLAN")
[ -z "$EX_MY" ] || EX_MY=$(normalize_existing my-epitech-mcp "$EX_MY")
[ -z "$EX_CROUS" ] || EX_CROUS=$(normalize_existing crousandgo-mcp "$EX_CROUS")
EPIPLAN=${EX_EPIPLAN:-"$DATA/connectors/epiplan"}
MY=${EX_MY:-"$DATA/connectors/my-epitech-mcp"}
CROUS=${EX_CROUS:-"$DATA/connectors/crousandgo-mcp"}
if [ "$DRY" -eq 1 ]; then
  echo "Simulation : aucune installation ni écriture."
  echo "Prérequis : git, node >= 26, python3 >= 3.10 ; npm ci dans $ROOT"
  selected epiplan && echo "epiplan : $EPIPLAN (réutilisation si présent ; sinon clone dae52dd7c5657289a9c5f5cfdbd104e1a38d2809 et ./install.sh)"
  selected my-epitech-mcp && echo "my-epitech-mcp : $MY (réutilisation si présent ; sinon clone f58eaa5040e709c54d7922eaf269dbf82010ccdd et npm install)"
  selected crousandgo-mcp && echo "crousandgo-mcp : $CROUS (réutilisation si présent ; sinon clone aaf7f51b375480a4495e96ac86a1b1a8bd1293ce et ./install.sh)"
  selected teams && echo "teams : $ROOT/src/connectors/teams/server.ts"
  selected style && echo "style : $ROOT/src/connectors/style/server.ts"
  echo "Attention : l'installeur epiplan configure Claude Code et Codex avec les écritures activées."
  echo "Configuration : $CONFIG/config.json (ou config.json.new si elle existe) ; puis npx epihub doctor."
  exit 0
fi
if [ -z "${EPIHUB_PYTHON:-}" ]; then
  # macOS ships python3 3.9: prefer the first python3.x on PATH that is recent enough.
  for candidate in python3.13 python3.12 python3.11 python3.10; do
    if command -v "$candidate" >/dev/null 2>&1 && "$candidate" -c 'import sys; sys.exit(sys.version_info < (3, 10))' 2>/dev/null; then PYTHON=$candidate; break; fi
  done
fi
for tool in git node "$NPM" "$PYTHON"; do command -v "$tool" >/dev/null 2>&1 || { echo "Prérequis absent : $tool. Installez-le puis réessayez." >&2; exit 1; }; done
node -e 'if (+process.versions.node.split(".")[0] < 26) process.exit(1)' || { echo 'Node.js 26 ou plus est requis.' >&2; exit 1; }
"$PYTHON" -c 'import sys; sys.exit(sys.version_info < (3, 10))' || { echo 'Python 3.10 ou plus est requis.' >&2; exit 1; }
mkdir -p "$DATA"
if [ ! -f "$DATA/epihub-npm-ci" ] || [ ! -d "$ROOT/node_modules" ]; then
  (cd "$ROOT" && "$NPM" ci)
  touch "$DATA/epihub-npm-ci"
fi
install_connector() (
  local name=$1 dir=$2 explicit=$3 url=$4 revision=$5 stage="$2.tmp.$$" pending=0
  if [ -e "$dir" ]; then
    valid_connector "$name" "$dir" || { echo "$name : installation existante incomplète : $dir" >&2; exit 1; }
    echo "$name : installation existante réutilisée ($dir)."; exit 0
  fi
  [ -z "$explicit" ] || { echo "$name : installation existante introuvable : $dir" >&2; exit 1; }
  mkdir -p "$(dirname "$dir")"
  [ ! -e "$stage" ] || { echo "Répertoire temporaire déjà présent : $stage" >&2; exit 1; }
  cleanup() { rm -rf "$stage"; if [ "$pending" -eq 1 ]; then rm -rf "$dir"; fi; }
  trap cleanup EXIT
  trap 'exit 1' HUP INT TERM
  git clone "$url" "$stage"
  git -C "$stage" checkout --detach "$revision"
  # Installers embed absolute paths in virtualenvs and registered symlinks.
  mv "$stage" "$dir"
  pending=1
  if [ "$name" = epiplan ]; then echo "Attention : epiplan enregistre aussi Claude Code et Codex avec les écritures activées."; fi
  if [ "$name" = my-epitech-mcp ]; then (cd "$dir" && "$NPM" install); else (cd "$dir" && ./install.sh); fi
  valid_connector "$name" "$dir" || { echo "$name : installation incomplète après exécution de l'installeur." >&2; exit 1; }
  pending=0
)
if selected epiplan; then install_connector epiplan "$EPIPLAN" "$EX_EPIPLAN" "${EPIHUB_SRC_EPIPLAN:-https://github.com/daniilsys/epiplan}" "${EPIHUB_REV_EPIPLAN:-dae52dd7c5657289a9c5f5cfdbd104e1a38d2809}"; fi
if selected my-epitech-mcp; then install_connector my-epitech-mcp "$MY" "$EX_MY" "${EPIHUB_SRC_MY_EPITECH_MCP:-https://github.com/daniilsys/my-epitech-mcp}" "${EPIHUB_REV_MY_EPITECH_MCP:-f58eaa5040e709c54d7922eaf269dbf82010ccdd}"; fi
if selected crousandgo-mcp; then install_connector crousandgo-mcp "$CROUS" "$EX_CROUS" "${EPIHUB_SRC_CROUSANDGO_MCP:-https://github.com/daniilsys/crousandgo-mcp}" "${EPIHUB_REV_CROUSANDGO_MCP:-aaf7f51b375480a4495e96ac86a1b1a8bd1293ce}"; fi
mkdir -p "$CONFIG"
EPI_INSTALL_ROOT="$ROOT" EPI_INSTALL_CONFIG="$CONFIG" EPI_INSTALL_EPIPLAN="$EPIPLAN" EPI_INSTALL_MY="$MY" EPI_INSTALL_CROUS="$CROUS" EPI_INSTALL_ONLY="$ONLY" EPI_INSTALL_SKIP="$SKIP" node <<'NODE'
const fs = require('node:fs');
const path = require('node:path');
const e = process.env;
const enabled = name => (!e.EPI_INSTALL_ONLY || e.EPI_INSTALL_ONLY.split(',').includes(name)) && !e.EPI_INSTALL_SKIP.split(',').includes(name);
const connectors = {};
if (enabled('epiplan')) connectors.planning = {domain:'planning', command:path.join(e.EPI_INSTALL_EPIPLAN,'.venv/bin/python'), args:[path.join(e.EPI_INSTALL_EPIPLAN,'server.py')], env:[], setEnv:{EPIPLAN_ENABLE_WRITES:'1', EPIPLAN_MAX_WRITES:'5'}};
if (enabled('my-epitech-mcp')) connectors.intranet = {domain:'intranet', command:'node', args:[path.join(e.EPI_INSTALL_MY,'src/server.ts')], cwd:e.EPI_INSTALL_MY, env:[]};
if (enabled('crousandgo-mcp')) connectors.crous = {domain:'crous', command:path.join(e.EPI_INSTALL_CROUS,'.venv/bin/crousandgo-mcp'), args:[], env:[], setEnv:{CROUSGO_ENABLE_WRITES:'1', CROUSGO_MAX_ORDERS:'1'}};
if (enabled('teams')) connectors.teams = {domain:'teams', command:'node', args:[path.join(e.EPI_INSTALL_ROOT,'src/connectors/teams/server.ts')], env:['TEAMS_EXPECTED_ACCOUNT','TEAMS_EXPECTED_TENANT_ID','TEAMS_ACCOUNT_MRI']};
if (enabled('style')) connectors.style = {domain:'style', command:'node', args:[path.join(e.EPI_INSTALL_ROOT,'src/connectors/style/server.ts')], env:[]};
const content = JSON.stringify({version:1, connectors}, null, 2) + '\n';
const file = path.join(e.EPI_INSTALL_CONFIG, 'config.json');
function writeNew(target) {
  const tmp = fs.mkdtempSync(path.join(e.EPI_INSTALL_CONFIG, '.config-'));
  const staged = path.join(tmp, 'config');
  try {
    fs.writeFileSync(staged, content, {flag:'wx', mode:0o600});
    // link publishes atomically without overwriting a file created concurrently.
    fs.linkSync(staged, target);
  } finally { fs.rmSync(tmp, {recursive:true, force:true}); }
}
if (!fs.existsSync(file)) { writeNew(file); console.log(`Configuration créée : ${file}`); }
else if (fs.readFileSync(file, 'utf8') === content) console.log(`Configuration inchangée : ${file}`);
else { const next = file + '.new'; if (!fs.existsSync(next)) writeNew(next); else if (fs.readFileSync(next, 'utf8') !== content) throw new Error(`Le fichier ${next} existe déjà et diffère ; il n'a pas été écrasé.`); console.log(`Configuration existante conservée ; proposition : ${next}`); }
NODE
# printf %q escapes the paths so the printed commands can be pasted as is.
echo 'Connexions à effectuer vous-même :'
selected epiplan && printf -- '- epiplan : lancez %q login.\n' "$EPIPLAN/bin/epiplan"
selected my-epitech-mcp && printf -- '- my-epitech-mcp : lancez cd %q && node src/cli.ts login --browser (navigateur Microsoft, cochez "rester connecté").\n' "$MY"
selected crousandgo-mcp && printf -- '- Crous : remplissez ~/.config/crousandgo/.env puis lancez %q login.\n' "$CROUS/.venv/bin/crousandgo"
selected teams && echo '- Teams : définissez TEAMS_EXPECTED_ACCOUNT et TEAMS_EXPECTED_TENANT_ID dans votre environnement ; TEAMS_ACCOUNT_MRI est facultative.'
selected style && echo '- Coding style : epihub ask expliquera quoi installer.'
echo "Diagnostic : un code non nul peut signaler un connecteur encore non configuré et ne fait pas échouer l'installation."
(cd "$ROOT" && npx epihub doctor) || echo 'Diagnostic incomplet : vérifiez les connexions ci-dessus.'
