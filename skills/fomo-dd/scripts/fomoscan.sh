#!/usr/bin/env bash
# Thin wrapper around the FomoScan Identity API (https://api.fomoscan.sh).
# Prints the credit cost of each call before making it so spend stays visible.
# Requires FOMOSCAN_API_KEY. Read-only; never sends anything but the path.
set -euo pipefail

BASE="${FOMOSCAN_BASE_URL:-https://api.fomoscan.sh}"
BASE="${BASE%/}"   # tolerate a trailing slash in the configured base

usage() {
  cat <<'USAGE'
Usage: fomoscan.sh <command> [args] [--confirm-expensive] [--before <id>] [--window 24h|7d|30d|all] [--order best|worst] [--at <epoch-ms>] [--period <value>]

Commands (CU = credit units charged per call):
  me                                 Key, plan, remaining units (0 CU)
  handle <handle>                    Handle -> user record and wallets (2,500 CU)
  id <user-id>                       User id -> same record (2,500 CU)
  wallet <address>                   Wallet -> user record (50,000 CU; needs --confirm-expensive)
  resolve <handle>                   Live crawl for a handle's wallets (POST, may return 202)
  pnl <handle>                       On-chain PnL windows for one account (2,500 CU)
  thesis-token <tokenAddress>        Theses for a token, newest first (250 CU per page)
  thesis-user <user-id>              Theses by a user (250 CU per page)
  thesis-user-token <user-id> <tokenAddress>
  leaderboard [--window W] [--order O]   FomoScan measured ranking (250 CU)
  graduated | trending | most-held   Token boards (250 CU)
  raw <GET path>                     Any other GET path under /v2 (no query string; pass flags instead)

Environment: FOMOSCAN_API_KEY (required), FOMOSCAN_BASE_URL (optional).
Output is the raw JSON body. Pipe through jq for filtering.
USAGE
}

[[ $# -ge 1 ]] || { usage; exit 1; }
cmd="$1"; shift

confirm=0; before=""; window=""; order=""; at=""; period=""; args=(); supplied=""
# A value that starts with '-' is another option, and an empty string (an
# unset shell variable) would silently fall back to the default request.
flag_value() {
  [[ $# -ge 2 && -n "$2" && "$2" != -* ]] || { echo "Flag $1 needs a non-empty value." >&2; exit 1; }
  printf '%s' "$2"
}
while [[ $# -gt 0 ]]; do
  case "$1" in
    --confirm-expensive) confirm=1; supplied="$supplied confirm-expensive" ;;
    --before) before=$(flag_value "$@"); supplied="$supplied before"; shift ;;
    --window) window=$(flag_value "$@"); supplied="$supplied window"; shift ;;
    --order) order=$(flag_value "$@"); supplied="$supplied order"; shift ;;
    --at) at=$(flag_value "$@"); supplied="$supplied at"; shift ;;
    --period) period=$(flag_value "$@"); supplied="$supplied period"; shift ;;
    -h|--help) usage; exit 0 ;;
    -*) echo "Unknown option: $1" >&2; usage; exit 1 ;;
    *) args+=("$1") ;;
  esac
  shift
done

# Exact positional arity per command, so a mistyped flag that fell through as
# a positional cannot silently start a billed call.
case "$cmd" in
  me|leaderboard|graduated|trending|most-held) expected=0 ;;
  handle|id|wallet|resolve|pnl|thesis-token|thesis-user|raw) expected=1 ;;
  thesis-user-token) expected=2 ;;
  *) echo "Unknown command: $cmd" >&2; usage; exit 1 ;;
esac
if [[ ${#args[@]} -ne $expected ]]; then
  echo "'$cmd' takes $expected positional argument(s), got ${#args[@]}." >&2; usage; exit 1
fi

# Per-command flag allowlist: a valid flag meant for another command must
# not spend credits on a request that ignores it.
case "$cmd" in
  wallet) allowed="confirm-expensive" ;;
  thesis-token|thesis-user|thesis-user-token) allowed="before" ;;
  leaderboard) allowed="window order" ;;
  graduated|trending|most-held) allowed="at" ;;
  raw) allowed="confirm-expensive before window order at period" ;;
  *) allowed="" ;;
esac
# Checked by whether the flag was supplied, not by its value, so '--at 0' is
# still a supplied flag.
for name in $supplied; do
  case " $allowed " in *" $name "*) ;; *) echo "--$name is not accepted by '$cmd'." >&2; exit 1 ;; esac
done

# Reject bad enum values locally; every leaderboard call is billed even on a 400.
case "$window" in ""|24h|7d|30d|all) ;; *) echo "--window must be one of 24h, 7d, 30d, all." >&2; exit 1 ;; esac
case "$order" in ""|best|worst) ;; *) echo "--order must be best or worst." >&2; exit 1 ;; esac
[[ -z "$at" || "$at" =~ ^[0-9]{1,16}$ ]] || { echo "--at must be epoch milliseconds (digits only)." >&2; exit 1; }
[[ -z "$period" || "$period" =~ ^[A-Za-z0-9_-]{1,16}$ ]] || { echo "--period must be a short alphanumeric value such as 30d." >&2; exit 1; }

if [[ -z "${FOMOSCAN_API_KEY:-}" ]]; then
  echo "FOMOSCAN_API_KEY is not set. Use the free wallet checker at https://www.fomoscan.sh/walletchecker instead." >&2
  exit 2
fi

strip_at() { printf '%s' "${1#@}"; }

# Percent-encode one path segment so a stray '/', '?', or '#' in user input
# cannot change which endpoint is called. Handles and addresses are ASCII.
enc() {
  local s="$1" out="" c i
  for (( i = 0; i < ${#s}; i++ )); do
    c="${s:i:1}"
    case "$c" in
      [a-zA-Z0-9._~-]) out+="$c" ;;
      *) out+=$(printf '%%%02X' "'$c") ;;
    esac
  done
  printf '%s' "$out"
}

call() {
  local method="$1" path="$2" cost="$3"
  # The wallet lookup is the one expensive call. Guard it here so every route,
  # including 'raw', hits the same check.
  if [[ "$path" == /v2/user/wallet/* ]]; then
    cost="50,000 CU hit / 250 miss"
    if [[ $confirm -ne 1 ]]; then
      echo "Wallet lookup costs 50,000 CU. Try copyfomo.com/find or the follower graph first." >&2
      echo "Re-run with --confirm-expensive to proceed." >&2
      exit 7
    fi
  fi
  echo "-> $method $path (cost: $cost)" >&2
  local code body
  # -g disables curl's {a,b} and [1-3] URL globbing so input cannot fan out.
  # --path-as-is stops curl from collapsing dot segments, so the path we
  # guarded is the path the server sees.
  # The key travels via a curl config on stdin, never in argv, so it does not
  # show up in process listings while the request is in flight.
  body=$(printf 'header = "Authorization: Bearer %s"\n' "$FOMOSCAN_API_KEY" | \
    curl -K - -sSg --path-as-is -X "$method" -m 30 \
    -H "Accept: application/json" \
    -w '\n%{http_code}' "$BASE$path")
  code="${body##*$'\n'}"
  body="${body%$'\n'*}"
  echo "<- HTTP $code" >&2
  printf '%s\n' "$body"
  case "$code" in
    2??) return 0 ;;
    401) echo "Unauthorized: check FOMOSCAN_API_KEY." >&2; return 3 ;;
    404) return 4 ;;
    429) echo "Rate limited or out of credits. Check 'me'." >&2; return 5 ;;
    *) return 6 ;;
  esac
}

qs() {
  local q=""
  [[ -n "$before" ]] && q="${q}&before=$(enc "$before")"
  [[ -n "$window" ]] && q="${q}&window=$window"
  [[ -n "$order" ]] && q="${q}&order=$order"
  [[ -n "$at" ]] && q="${q}&at=$at"
  [[ -n "$period" ]] && q="${q}&period=$period"
  [[ -n "$q" ]] && printf '?%s' "${q#&}"
}

need() { [[ ${#args[@]} -ge $1 ]] || { echo "Missing argument for '$cmd'." >&2; usage; exit 1; }; }

case "$cmd" in
  me)         call GET "/v2/me" "0 CU" ;;
  handle)     need 1; call GET "/v2/user/handle/$(enc "$(strip_at "${args[0]}")")" "2,500 CU hit / 250 miss" ;;
  id)         need 1; call GET "/v2/user/id/$(enc "${args[0]}")" "2,500 CU hit / 250 miss" ;;
  wallet)     need 1; call GET "/v2/user/wallet/$(enc "${args[0]}")" "50,000 CU hit / 250 miss" ;;
  resolve)    need 1; call POST "/v2/user/handle/$(enc "$(strip_at "${args[0]}")")/resolve" "unstated; live crawl" ;;
  pnl)        need 1; call GET "/v2/user/handle/$(enc "$(strip_at "${args[0]}")")/pnl" "2,500 CU" ;;
  thesis-token) need 1; call GET "/v2/thesis/token/$(enc "${args[0]}")$(qs)" "250 CU per page" ;;
  thesis-user)  need 1; call GET "/v2/thesis/user/$(enc "${args[0]}")$(qs)" "250 CU per page" ;;
  thesis-user-token) need 2; call GET "/v2/thesis/user/$(enc "${args[0]}")/token/$(enc "${args[1]}")$(qs)" "250 CU per page" ;;
  leaderboard) call GET "/v2/leaderboard/traders-fomoscan$(qs)" "250 CU" ;;
  graduated)  call GET "/v2/leaderboard/tokens/graduated$(qs)" "250 CU" ;;
  trending)   call GET "/v2/leaderboard/tokens/trending$(qs)" "250 CU" ;;
  most-held)  call GET "/v2/leaderboard/tokens/most-held$(qs)" "250 CU" ;;
  raw)
    need 1
    [[ "${args[0]}" == /v2/* ]] || { echo "raw takes a path starting with /v2/." >&2; exit 1; }
    # Dot segments, empty segments, and encoded forms would let a path reach
    # a different endpoint than the one the cost guard inspected.
    # Any percent escape is rejected outright: the server decodes them, so
    # %77allet would reach the wallet endpoint past the guard.
    case "${args[0]}" in
      *//*|*/./*|*/../*|*/.|*/..|*%*|*\?*|*\#*)
        echo "raw path must be a plain /v2 path without percent escapes, dot segments, empty segments, or a query string." >&2; exit 1 ;;
    esac
    call GET "${args[0]}$(qs)" "see fomoscan-api.md" ;;
  *) echo "Unknown command: $cmd" >&2; usage; exit 1 ;;
esac
