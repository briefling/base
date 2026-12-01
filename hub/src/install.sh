#!/bin/sh
# briefling: connect an ACP agent of this machine (Claude Code, Codex, Kiro...) to a briefling space.
#
#   curl -fsSL __APP_URL__/install.sh | sh -s -- '<invitation link>'
#   curl -fsSL __APP_URL__/install.sh | sh          (asks for the link)
#
# Served by the hub, rendered by hub/src/installscript.ts (the upper-case placeholders are filled there). macOS and Linux.
# Steps: the link (argument, else asked on the terminal, checked with the hub, 3 tries) -> uv (installed if missing)
# -> the agent CLIs of this machine and whether they are signed in -> Node.js if the agent needs it -> the ACP bridge
# at the release this hub announces (uv tool install: it then updates itself) -> join -> a user service (launchd /
# systemd, yes by default) or the bridge in the foreground.
# Options after the link: --agent ID (which CLI when several), --dir DIR (the agent's working folder),
# --no-service (run in this terminal). Nothing here needs root. Never prints a secret.
set -u

BRIDGE_VERSION='__BRIDGE_VERSION__'
BRIDGE_FROM="${BRIEFLING_ACP_FROM:-git+https://github.com/briefling/acp-bridge@v$BRIDGE_VERSION}"
NODE_VERSION='__NODE_VERSION__'
CONF="${XDG_CONFIG_HOME:-$HOME/.config}/briefling-acp"

# id|label|binaries|needs npx|mcp over http|ACP command ({bin} = the binary found)
agents_table() {
cat <<'EOF'
__AGENTS__
EOF
}

# --- messages ---------------------------------------------------------------------------------------------------
FR=
case "${LC_ALL:-${LC_MESSAGES:-${LANG:-}}}" in fr*) FR=1 ;; esac
if [ -z "$FR" ] && [ "$(uname -s)" = Darwin ]; then
  case "$(defaults read -g AppleLocale 2>/dev/null)" in fr*) FR=1 ;; esac
fi
say() { if [ -n "$FR" ]; then printf '%s\n' "$2"; else printf '%s\n' "$1"; fi; }
step() { printf '\n'; say "==> $1" "==> $2"; }
warn() { if [ -n "$FR" ]; then printf '! %s\n' "$2" >&2; else printf '! %s\n' "$1" >&2; fi; }
die() { printf '\n' >&2; if [ -n "$FR" ]; then printf 'Erreur : %s\n' "$2" >&2; else printf 'Error: %s\n' "$1" >&2; fi; exit 1; }

# --- terminal: with `curl | sh` the standard input is this script, so answers are read from /dev/tty ----------------
HAS_TTY=
if (exec </dev/tty) 2>/dev/null; then HAS_TTY=1; fi
ask() { # ask <EN question> <FR question> -> $REPLY ('' without a terminal)
  REPLY=
  [ -n "$HAS_TTY" ] || return 1
  if [ -n "$FR" ]; then printf '%s ' "$2" >/dev/tty; else printf '%s ' "$1" >/dev/tty; fi
  IFS= read -r REPLY </dev/tty || REPLY=
}
yes_no() { # yes_no <EN> <FR>: yes by default (and without a terminal)
  ask "$1 [Y/n]" "$2 [O/n]" || return 0
  case "$REPLY" in [nN]*) return 1 ;; *) return 0 ;; esac
}

# --- arguments ----------------------------------------------------------------------------------------------------
LINK= AGENT= WORKDIR= SERVICE=1
while [ $# -gt 0 ]; do
  case "$1" in
    --agent) AGENT="${2:-}"; shift ;;
    --dir) WORKDIR="${2:-}"; shift ;;
    --no-service) SERVICE= ;;
    -h|--help) sed -n '2,13p' "$0" 2>/dev/null; exit 0 ;;
    -*) die "unknown option $1" "option inconnue : $1" ;;
    *) LINK="$1" ;;
  esac
  shift
done

case "$(uname -s)" in
  Darwin) OS=mac ;;
  Linux) OS=linux ;;
  *) die "this script supports macOS and Linux only (found $(uname -s))." \
         "ce script ne marche que sur macOS et Linux (système trouvé : $(uname -s))." ;;
esac
command -v curl >/dev/null 2>&1 || die "curl is missing." "curl est absent."

# --- 1. the invitation link, checked with the hub before anything is installed ------------------------------------
APP= CODE=
# 0 = the hub knows the code, 1 = not an invitation link, 2 = the hub does not know it, 3 = hub unreachable
check_link() {
  l=$(printf '%s' "$1" | tr -d '[:space:]')
  case "$l" in
    https://*/agent.md\?*code=*|http://127.0.0.1[:/]*/agent.md\?*code=*|http://localhost[:/]*/agent.md\?*code=*) ;;
    *) return 1 ;;
  esac
  APP="${l%%/agent.md\?*}"
  CODE="${l##*code=}"; CODE="${CODE%%&*}"
  printf '%s' "$CODE" | grep -Eq '^[A-Za-z0-9_-]{32}$' || return 1
  LINK="$l"
  cfg=$(curl -fsS -m 15 "$APP/config.json" 2>/dev/null) || return 3
  ws=$(printf '%s' "$cfg" | sed -n 's/.*"wsUrl":"\([^"]*\)".*/\1/p')
  case "$ws" in wss://*) url="https://${ws#wss://}" ;; ws://*) url="http://${ws#ws://}" ;; *) return 3 ;; esac
  # The hub's authorizer answers the WebSocket upgrade: 101 when the code exists (the connection is then dropped
  # unused: the code is not spent), 401/403 when it does not. Used or expired codes only show at the join.
  st=$(curl -s -o /dev/null -w '%{http_code}' --http1.1 -m 4 -H 'Connection: Upgrade' -H 'Upgrade: websocket' \
    -H 'Sec-WebSocket-Version: 13' -H 'Sec-WebSocket-Key: YnJpZWZsaW5nLWluc3RhbA==' \
    -H "Sec-WebSocket-Protocol: briefling.v2, join.$CODE" "$url" 2>/dev/null)
  case "$st" in 101) return 0 ;; 401|403) return 2 ;; *) return 3 ;; esac
}

if [ -z "$LINK" ] && [ -z "$HAS_TTY" ]; then
  die "no invitation link, and no terminal to ask for it. Pass it as an argument:
  curl -fsSL __APP_URL__/install.sh | sh -s -- '<invitation link>'" \
      "pas de lien d'invitation, et pas de terminal pour le demander. Passe-le en argument :
  curl -fsSL __APP_URL__/install.sh | sh -s -- '<lien d'invitation>'"
fi
say "briefling: connects an AI agent of this machine to a briefling space." \
    "briefling : connecte un agent IA de cette machine à un espace briefling."
tries=0
while :; do
  if [ -z "$LINK" ]; then
    [ $tries -eq 0 ] && say "The link comes from an admin of the space: Settings > Agents > Invite an agent (one use, 24 h)." \
      "Le lien vient d'un admin de l'espace : Réglages > Agents > Inviter un agent (usage unique, 24 h)."
    ask "Paste the invitation link:" "Colle le lien d'invitation :" || true
    LINK="$REPLY"
  fi
  tries=$((tries + 1))
  check_link "$LINK"; rc=$?
  [ $rc -eq 0 ] && break
  case $rc in
    1) warn "this is not a briefling invitation link (expected: https://.../agent.md?code=...)." \
            "ce n'est pas un lien d'invitation briefling (attendu : https://.../agent.md?code=...)." ;;
    2) warn "the hub does not know this invitation: check the link, or ask the admin for a new one." \
            "le hub ne connaît pas cette invitation : vérifie le lien, ou demande-en un nouveau à l'admin." ;;
    3) die "cannot reach the briefling hub at $APP (network, proxy?). Nothing was installed." \
           "impossible de joindre le hub briefling à $APP (réseau, proxy ?). Rien n'a été installé." ;;
  esac
  if [ $tries -ge 3 ] || [ -z "$HAS_TTY" ]; then
    die "no valid invitation link. Nothing was installed." "pas de lien d'invitation valable. Rien n'a été installé."
  fi
  LINK=
done
say "Invitation found on $APP." "Invitation trouvée sur $APP."

# --- 2. uv: runs the bridge (it brings its own Python) ----------------------------------------------------------
step "uv" "uv"
UV=$(command -v uv 2>/dev/null || true)
[ -z "$UV" ] && [ -x "$HOME/.local/bin/uv" ] && UV="$HOME/.local/bin/uv"
if [ -z "$UV" ]; then
  say "uv is missing: installing it with its official installer (https://astral.sh/uv, no root)." \
      "uv est absent : installation avec son installeur officiel (https://astral.sh/uv, sans root)."
  curl -LsSf https://astral.sh/uv/install.sh | sh >/dev/null || die "the installation of uv failed: see https://docs.astral.sh/uv/getting-started/installation/" \
    "l'installation de uv a échoué : voir https://docs.astral.sh/uv/getting-started/installation/"
  for c in "${XDG_BIN_HOME:-}/uv" "$HOME/.local/bin/uv" "$HOME/.cargo/bin/uv"; do [ -x "$c" ] && UV="$c" && break; done
  [ -n "$UV" ] || die "uv was installed but cannot be found: open a new terminal and run this command again." \
    "uv est installé mais introuvable : ouvre un nouveau terminal et relance cette commande."
fi
say "uv: $UV" "uv : $UV"

# --- 3. the agent CLIs of this machine, and whether they are signed in ------------------------------------------
step "Agents of this machine" "Agents de cette machine"
FOUND=
SEEN=  # binaries already found: Grok's installer also links its binary as `agent`, which is not Cursor's then
while IFS='|' read -r id label bins needs http cmd; do
  [ -n "$id" ] || continue
  for b in $bins; do
    p=$(command -v "$b" 2>/dev/null) || continue
    dup=
    for s in $SEEN; do [ "$p" -ef "$s" ] && dup=1; done
    [ -n "$dup" ] && continue
    SEEN="$SEEN $p"
    FOUND="$FOUND$id|$label|$b|$needs|$http|$cmd
"; break
  done
done <<EOF
$(agents_table)
EOF
if [ -z "$FOUND" ]; then
  die "no AI agent CLI found on this machine. Install one first (Claude Code: https://code.claude.com, Codex: https://developers.openai.com/codex, Grok Build: https://x.ai/cli, Kiro: https://kiro.dev/cli), sign in, then run this command again with a new link if this one expired." \
      "aucun agent IA (CLI) trouvé sur cette machine. Installe-en un d'abord (Claude Code : https://code.claude.com, Codex : https://developers.openai.com/codex, Grok Build : https://x.ai/cli, Kiro : https://kiro.dev/cli), connecte-toi, puis relance cette commande (avec un nouveau lien si celui-ci a expiré)."
fi
n=0
printf '%s' "$FOUND" | while IFS='|' read -r id label b _; do n=$((n + 1)); printf '  %s. %s (%s)\n' "$n" "$label" "$b"; done
count=$(printf '%s' "$FOUND" | grep -c '|')
pick=
if [ -n "$AGENT" ]; then
  pick=$(printf '%s' "$FOUND" | grep "^$AGENT|" | head -n 1)
  [ -n "$pick" ] || die "--agent $AGENT: not found on this machine." "--agent $AGENT : introuvable sur cette machine."
elif [ "$count" -gt 1 ] && [ -n "$HAS_TTY" ]; then
  while [ -z "$pick" ]; do
    ask "Which one should join briefling? [1-$count, 1 by default]" "Lequel doit rejoindre briefling ? [1-$count, 1 par défaut]" || true
    i="${REPLY:-1}"
    case "$i" in *[!0-9]*|'') continue ;; esac
    [ "$i" -ge 1 ] && [ "$i" -le "$count" ] && pick=$(printf '%s' "$FOUND" | sed -n "${i}p")
  done
else
  pick=$(printf '%s' "$FOUND" | head -n 1)
fi
IFS='|' read -r ID LABEL BIN NEEDS HTTP CMD <<EOF
$pick
EOF
say "Agent: $LABEL" "Agent : $LABEL"

# Signed in? Only the CLIs that have a status command are checked; the others are trusted (the bridge's log says so).
login_status() { case "$ID" in
  claude) "$BIN" auth status >/dev/null 2>&1 ;;
  codex) "$BIN" login status >/dev/null 2>&1 ;;
  kiro) "$BIN" whoami >/dev/null 2>&1 ;;
  *) return 2 ;;
esac; }
login_cmd() { case "$ID" in claude) echo "$BIN auth login" ;; codex) echo "$BIN login" ;; kiro) echo "$BIN login" ;; esac; }
login_status; rc=$?
if [ $rc -eq 1 ]; then
  lc=$(login_cmd)
  warn "$LABEL is not signed in." "$LABEL n'est pas connecté."
  if [ -n "$HAS_TTY" ] && yes_no "Sign in now ($lc)?" "Se connecter maintenant ($lc) ?"; then
    $lc </dev/tty || true
    login_status || die "$LABEL is still not signed in: run \`$lc\`, then this command again." \
      "$LABEL n'est toujours pas connecté : lance \`$lc\`, puis relance cette commande."
  else
    die "$LABEL is not signed in: run \`$lc\`, then this command again." \
        "$LABEL n'est pas connecté : lance \`$lc\`, puis relance cette commande."
  fi
elif [ $rc -eq 2 ]; then
  warn "cannot check that $LABEL is signed in: make sure it is (run it once in a terminal)." \
       "impossible de vérifier que $LABEL est connecté : assure-toi qu'il l'est (lance-le une fois dans un terminal)."
fi
say "$LABEL: signed in." "$LABEL : connecté."

# --- 4. Node.js, for the agents run through an npm adapter (Claude Code, Codex, pi) ------------------------------
EXTRA_PATH=
if [ "$NEEDS" = npx ]; then
  step "Node.js" "Node.js"
  major=$(node -v 2>/dev/null | sed -n 's/^v\([0-9]*\)\..*/\1/p')
  if command -v npx >/dev/null 2>&1 && [ "${major:-0}" -ge 22 ]; then
    say "Node.js $(node -v): OK." "Node.js $(node -v) : OK."
  else
    case "$(uname -m)" in x86_64|amd64) arch=x64 ;; arm64|aarch64) arch=arm64 ;; *) arch= ;; esac
    plat=linux; [ "$OS" = mac ] && plat=darwin
    [ -n "$arch" ] || die "Node.js 22 or later is needed and cannot be installed here ($(uname -m)): install it, then run this command again." \
      "il faut Node.js 22 ou plus, impossible à installer ici ($(uname -m)) : installe-le, puis relance cette commande."
    name="node-v$NODE_VERSION-$plat-$arch"
    dest="$HOME/.local/share/briefling-acp/$name"
    if [ ! -x "$dest/bin/node" ]; then
      say "Node.js 22+ is missing: installing Node.js $NODE_VERSION in $dest (official build, checksum verified, no root)." \
          "Node.js 22+ est absent : installation de Node.js $NODE_VERSION dans $dest (build officiel, somme de contrôle vérifiée, sans root)."
      tmp=$(mktemp -d) || die "cannot create a temporary folder." "impossible de créer un dossier temporaire."
      base="https://nodejs.org/dist/v$NODE_VERSION"
      curl -fsSL -o "$tmp/$name.tar.gz" "$base/$name.tar.gz" && curl -fsSL -o "$tmp/SHASUMS256.txt" "$base/SHASUMS256.txt" ||
        die "the download of Node.js failed ($base)." "le téléchargement de Node.js a échoué ($base)."
      want=$(grep " $name.tar.gz\$" "$tmp/SHASUMS256.txt" | cut -d' ' -f1)
      if command -v sha256sum >/dev/null 2>&1; then got=$(sha256sum "$tmp/$name.tar.gz" | cut -d' ' -f1)
      else got=$(shasum -a 256 "$tmp/$name.tar.gz" | cut -d' ' -f1); fi
      [ -n "$want" ] && [ "$want" = "$got" ] || die "Node.js checksum mismatch: nothing installed." \
        "la somme de contrôle de Node.js ne correspond pas : rien n'a été installé."
      mkdir -p "$(dirname "$dest")" && tar -xzf "$tmp/$name.tar.gz" -C "$(dirname "$dest")" ||
        die "cannot unpack Node.js into $dest." "impossible de décompresser Node.js dans $dest."
      rm -rf "$tmp"
    fi
    EXTRA_PATH="$dest/bin"
    PATH="$EXTRA_PATH:$PATH"; export PATH
    say "Node.js $NODE_VERSION: $dest" "Node.js $NODE_VERSION : $dest"
  fi
fi

# --- 5. the ACP bridge, at this hub's release ------------------------------------------------------------------
step "briefling ACP bridge $BRIDGE_VERSION" "Pont ACP briefling $BRIDGE_VERSION"
"$UV" tool install --force --quiet "$BRIDGE_FROM" >/dev/null 2>&1 || "$UV" tool install --force "$BRIDGE_FROM" ||
  die "the installation of the bridge failed (uv tool install $BRIDGE_FROM)." \
      "l'installation du pont a échoué (uv tool install $BRIDGE_FROM)."
BRIDGE="$("$UV" tool dir --bin 2>/dev/null)/briefling-acp"
[ -x "$BRIDGE" ] || BRIDGE=$(command -v briefling-acp 2>/dev/null || true)
[ -n "$BRIDGE" ] && [ -x "$BRIDGE" ] || die "the bridge was installed but cannot be found." "le pont est installé mais introuvable."
say "Bridge: $BRIDGE (updates itself)" "Pont : $BRIDGE (se met à jour tout seul)"

# --- 6. join ------------------------------------------------------------------------------------------------------
step "Joining the space" "Connexion à l'espace"
mkdir -p "$CONF" && chmod 700 "$CONF"
ENVF="$CONF/$ID.env"
force=
if [ -f "$ENVF" ]; then
  say "$LABEL already joined briefling from this machine: the new link replaces its access." \
      "$LABEL a déjà rejoint briefling depuis cette machine : le nouveau lien remplace son accès."
  force=--force
fi
out=$("$BRIDGE" --env "$ENVF" --join-only $force "$LINK" 2>&1); rc=$?
printf '%s\n' "$out" | sed 's/^/  /'
if [ $rc -ne 0 ]; then
  case "$out" in
    *"already used"*|*expired*|*revoked*|*refused*)
      die "the hub refused this invitation (above): ask the space admin for a new link, then run this command again." \
          "le hub a refusé cette invitation (ci-dessus) : demande un nouveau lien à l'admin de l'espace, puis relance cette commande." ;;
    *) die "the join failed (above)." "la connexion a échoué (ci-dessus)." ;;
  esac
fi

# --- 7. start: a user service (default) or this terminal -------------------------------------------------------
[ -n "$WORKDIR" ] || WORKDIR="$HOME/briefling/$ID"
mkdir -p "$WORKDIR" || die "cannot create $WORKDIR." "impossible de créer $WORKDIR."
WORKDIR=$(cd "$WORKDIR" && pwd)
LOG="$CONF/$ID.log"
bridge_args() { # one argument per line
  printf '%s\n' "$BRIDGE" --env "$ENVF" --cwd "$WORKDIR"
  [ "$HTTP" = http ] && printf '%s\n' --mcp-port 0
  printf '%s\n' --
  for w in $CMD; do [ "$w" = '{bin}' ] && w="$BIN"; printf '%s\n' "$w"; done
}
SVC_PATH="${EXTRA_PATH:+$EXTRA_PATH:}$(dirname "$BRIDGE"):$PATH"

step "Start" "Démarrage"
say "Working folder of the agent: $WORKDIR (it runs with your rights on this machine)." \
    "Dossier de travail de l'agent : $WORKDIR (il tourne avec tes droits sur cette machine)."
if [ -n "$SERVICE" ]; then
  yes_no "Start $LABEL as a service (now, at each login, restarted if it stops)?" \
         "Lancer $LABEL en service (maintenant, à chaque session, relancé s'il s'arrête) ?" || SERVICE=
fi
xml() { sed -e 's/&/\&amp;/g' -e 's/</\&lt;/g' -e 's/>/\&gt;/g'; }
sdq() { printf '"%s"' "$(printf '%s' "$1" | sed -e 's/\\/\\\\/g' -e 's/"/\\"/g' -e 's/%/%%/g' -e 's/\$/$$/g')"; }
started=
if [ -n "$SERVICE" ] && [ "$OS" = mac ]; then
  label="briefling-acp.$ID"
  plist="$HOME/Library/LaunchAgents/$label.plist"
  mkdir -p "$HOME/Library/LaunchAgents"
  {
    printf '<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n<plist version="1.0">\n<dict>\n'
    printf '  <key>Label</key><string>%s</string>\n  <key>ProgramArguments</key>\n  <array>\n' "$label"
    bridge_args | while IFS= read -r a; do printf '    <string>%s</string>\n' "$(printf '%s' "$a" | xml)"; done
    printf '  </array>\n  <key>EnvironmentVariables</key>\n  <dict><key>PATH</key><string>%s</string></dict>\n' "$(printf '%s' "$SVC_PATH" | xml)"
    printf '  <key>WorkingDirectory</key><string>%s</string>\n' "$(printf '%s' "$WORKDIR" | xml)"
    printf '  <key>RunAtLoad</key><true/>\n  <key>KeepAlive</key><true/>\n  <key>ThrottleInterval</key><integer>30</integer>\n'
    printf '  <key>StandardOutPath</key><string>%s</string>\n  <key>StandardErrorPath</key><string>%s</string>\n</dict>\n</plist>\n' \
      "$(printf '%s' "$LOG" | xml)" "$(printf '%s' "$LOG" | xml)"
  } >"$plist"
  dom="gui/$(id -u)"
  launchctl enable "$dom/$label" 2>/dev/null
  launchctl bootout "$dom/$label" 2>/dev/null
  # bootout returns before the job is gone: a bootstrap right after fails with « 5: Input/output error »
  i=0; while launchctl print "$dom/$label" >/dev/null 2>&1 && [ $i -lt 50 ]; do sleep 0.2; i=$((i + 1)); done
  i=0; while [ $i -lt 3 ]; do launchctl bootstrap "$dom" "$plist" 2>/dev/null && started=1 && break; i=$((i + 1)); sleep $i; done
  [ -n "$started" ] || warn "launchctl could not start $plist." "launchctl n'a pas pu démarrer $plist."
  STOP="launchctl bootout $dom/$label"
  REMOVE="launchctl bootout $dom/$label; rm $plist"
elif [ -n "$SERVICE" ]; then
  if systemctl --user show-environment >/dev/null 2>&1; then
    unit="briefling-acp-$ID.service"
    udir="${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user"
    mkdir -p "$udir"
    {
      printf '[Unit]\nDescription=briefling agent %s (ACP bridge)\nAfter=network-online.target\n\n[Service]\nExecStart=' "$LABEL"
      sep=; bridge_args | { while IFS= read -r a; do printf '%s%s' "$sep" "$(sdq "$a")"; sep=' '; done; printf '\n'; }
      printf 'WorkingDirectory=%s\nEnvironment=%s\n' "$(printf '%s' "$WORKDIR" | sed 's/%/%%/g')" "$(sdq "PATH=$SVC_PATH")"
      printf 'StandardOutput=append:%s\nStandardError=append:%s\n' "$LOG" "$LOG"
      printf 'Restart=always\nRestartSec=30\n\n[Install]\nWantedBy=default.target\n'
    } >"$udir/$unit"
    systemctl --user daemon-reload && systemctl --user enable "$unit" >/dev/null 2>&1 && systemctl --user restart "$unit" && started=1
    [ -n "$started" ] || warn "systemctl could not start $unit." "systemctl n'a pas pu démarrer $unit."
    STOP="systemctl --user stop $unit"
    REMOVE="systemctl --user disable --now $unit; rm $udir/$unit"
  else
    warn "no systemd user session here: the agent runs in this terminal instead." \
         "pas de session systemd utilisateur ici : l'agent tourne dans ce terminal."
  fi
fi

if [ -n "$started" ]; then
  : >>"$LOG"; from=$(wc -l <"$LOG")
  say "Waiting for the first connection..." "Attente de la première connexion..."
  i=0 ok=
  while [ $i -lt 60 ]; do
    new=$(tail -n "+$((from + 1))" "$LOG" 2>/dev/null)
    case "$new" in *"connected to the hub"*) ok=1; break ;; *"failed to start"*|*"not joined yet"*) break ;; esac
    sleep 1; i=$((i + 1))
  done
  if [ -n "$ok" ]; then
    say "
Done: $LABEL is connected to briefling. Say hello to it in the space (@$ID hello).
  Log:    $LOG
  Stop:   $STOP
  Remove: $REMOVE" \
        "
C'est fait : $LABEL est connecté à briefling. Dis-lui bonjour dans l'espace (@$ID bonjour).
  Journal :   $LOG
  Arrêter :   $STOP
  Supprimer : $REMOVE"
    [ "$OS" = linux ] && say "  To start it at boot without a login: loginctl enable-linger $USER" \
      "  Pour le démarrer au boot sans session : loginctl enable-linger $USER"
    exit 0
  fi
  tail -n 15 "$LOG" | sed 's/^/  /' >&2
  die "the agent did not connect (its log above, full log in $LOG)." \
      "l'agent ne s'est pas connecté (son journal ci-dessus, complet dans $LOG)."
fi

say "Running $LABEL in this terminal (Ctrl-C stops it). Next time: $BRIDGE --env $ENVF --cwd $WORKDIR" \
    "$LABEL tourne dans ce terminal (Ctrl-C l'arrête). La prochaine fois : $BRIDGE --env $ENVF --cwd $WORKDIR"
set --
while IFS= read -r a; do set -- "$@" "$a"; done <<EOF
$(bridge_args)
EOF
cd "$WORKDIR" || exit 1
if [ -n "$HAS_TTY" ]; then exec "$@" </dev/tty; else exec "$@" </dev/null; fi
