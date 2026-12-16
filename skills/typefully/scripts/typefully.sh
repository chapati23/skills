#!/usr/bin/env bash
set -euo pipefail

API_BASE="https://api.typefully.com/v2"
CURL_MAX_TIME=60
UPLOAD_MAX_TIME=600
MEDIA_WAIT_SECONDS=120
MEDIA_POLL_SECONDS=2
SCRIPT_DIR=$(CDPATH='' cd -- "$(dirname "${BASH_SOURCE[0]}")" && pwd)
POSTS_PY="$SCRIPT_DIR/typefully_posts.py"
SOCIAL_SET_ID=""
API_KEY=""

# --- Helpers ---

die() { echo "Error: $*" >&2; exit 1; }

get_api_key() {
  API_KEY="${TYPEFULLY_API_KEY:-}"
  if [[ -z "$API_KEY" ]]; then
    command -v pass >/dev/null 2>&1 || die "'pass' is not installed. Set TYPEFULLY_API_KEY env var or install pass."
    API_KEY=$(pass typefully/api-key 2>/dev/null) || die "Could not retrieve API key. Set TYPEFULLY_API_KEY or store in pass typefully/api-key"
  fi
}

resolve_social_set_id() {
  SOCIAL_SET_ID="${TYPEFULLY_SOCIAL_SET_ID:-}"
  if [[ -z "$SOCIAL_SET_ID" ]]; then
    SOCIAL_SET_ID=$(pass typefully/social-set-id 2>/dev/null) || true
  fi
  if [[ -z "$SOCIAL_SET_ID" ]]; then
    # Auto-detect from API
    local response
    response=$(api GET "/social-sets")
    local count
    # The list is paginated: {"count": <total>, "results": [...]}
    count=$(printf '%s' "$response" | python3 -c 'import sys,json; print(int(json.load(sys.stdin)["count"]))' 2>/dev/null) || die "Failed to parse social sets response"
    if [[ "$count" -eq 0 ]]; then
      die "No social sets found. Check your Typefully account."
    elif [[ "$count" -eq 1 ]]; then
      SOCIAL_SET_ID=$(printf '%s' "$response" | python3 -c 'import sys,json; print(json.load(sys.stdin)["results"][0]["id"])')
    else
      die "Multiple social sets found. Set TYPEFULLY_SOCIAL_SET_ID or store in pass typefully/social-set-id. Use list-social-sets to see options."
    fi
  fi
  [[ "$SOCIAL_SET_ID" =~ ^[0-9]+$ ]] || die "Invalid social_set_id: $SOCIAL_SET_ID"
}

validate_draft_id() {
  [[ "$1" =~ ^[0-9]+$ ]] || die "Invalid draft ID: $1 (must be numeric)"
}

validate_schedule() {
  local val="$1"
  case "$val" in
    next-free-slot|now) return 0 ;;
  esac
  # ISO 8601 with the timezone Typefully requires, anchored at both ends:
  # the value is interpolated into JSON
  if [[ "$val" =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(\.[0-9]+)?(Z|[+-][0-9]{2}:?[0-9]{2})$ ]]; then
    return 0
  fi
  die "Invalid schedule value: $val (expected a future ISO 8601 time with timezone, 'next-free-slot', or 'now')"
}

validate_platform() {
  local p="$1"
  [[ "$p" =~ ^(x|linkedin|threads|bluesky|mastodon)$ ]] || die "Invalid platform: $p (allowed: x, linkedin, threads, bluesky, mastodon)"
}

api() {
  local method="$1" endpoint="$2"
  shift 2

  local http_code body tmpfile rc=0
  # An explicit template: macOS mktemp without one ignores TMPDIR and writes to
  # the Darwin user temp folder, which a sandbox may not allow.
  tmpfile=$(mktemp "${TMPDIR:-/tmp}/typefully.XXXXXX")

  # The key goes to curl on stdin (-H @-), never in argv, where ps would show it.
  # curl enforces the deadline itself; a timed-out write is never retried.
  http_code=$(printf 'Authorization: Bearer %s\n' "$API_KEY" |
    curl -s --connect-timeout 10 --max-time "$CURL_MAX_TIME" \
    -w '%{http_code}' -o "$tmpfile" -X "$method" "${API_BASE}${endpoint}" \
    -H @- \
    -H "Content-Type: application/json" \
    "$@") || rc=$?
  if (( rc != 0 )); then
    rm -f "$tmpfile"
    (( rc == 28 )) && die "Request timed out after ${CURL_MAX_TIME}s; a write may still have applied, so check the draft before retrying"
    die "curl failed (network error, exit $rc)"
  fi

  body=$(cat "$tmpfile")
  rm -f "$tmpfile"

  case "$http_code" in
    2[0-9][0-9]) printf '%s' "$body" ;;
    401) die "Authentication failed (401). Check your API key." ;;
    404) die "Not found (404). Check the resource ID." ;;
    429) die "Rate limited (429). Try again later." ;;
    *)   die "API error (HTTP $http_code): $body" ;;
  esac
}

# Prints the "platforms" object (typefully_posts.py). stdin: the current draft
# JSON on edit, empty on create; remaining arguments are --media values.
# mode is "create" or "edit"; edit requires a draft with a platforms object.
build_platforms_json() {
  local mode="$1" text="$2" is_thread="$3" platforms="$4" p
  shift 4
  [[ "$platforms" =~ ^[a-z]+(,[a-z]+)*$ ]] ||
    die "Invalid platform list: $platforms (comma-separated, no empty names)"
  local plats=()
  IFS=',' read -ra plats <<< "$platforms"
  for p in "${plats[@]}"; do
    validate_platform "$p"
  done
  python3 -I "$POSTS_PY" "$mode" "$text" "$is_thread" "$platforms" "$@"
}

# --- Commands ---

cmd_list_social_sets() {
  api GET "/social-sets"
}

cmd_list_drafts() {
  local status="${1:-}" limit="${2:-10}"
  [[ -z "$status" || "$status" =~ ^(draft|scheduled|planned|publishing|published|error)$ ]] ||
    die "Invalid status: $status (allowed: draft, scheduled, planned, publishing, published, error)"
  if ! [[ "$limit" =~ ^[0-9]+$ ]] || (( 10#$limit < 1 || 10#$limit > 50 )); then
    die "Invalid limit: $limit (must be 1 to 50)"
  fi
  local url="/social-sets/${SOCIAL_SET_ID}/drafts?limit=${limit}"
  if [[ -n "$status" ]]; then
    url="${url}&status=${status}"
  fi
  api GET "$url"
}

cmd_get_draft() {
  local draft_id="$1"
  validate_draft_id "$draft_id"
  api GET "/social-sets/${SOCIAL_SET_ID}/drafts/${draft_id}"
}

# Sets the caller's text to all of stdin. $(cat) alone drops the last newline,
# and a thread separator at the end would then become text. Call it after the
# options are checked, so that a bad option never waits for input.
read_stdin_text() {
  text=$(cat; printf .)
  text="${text%.}"
}

cmd_create_draft() {
  local text="" from_stdin=false
  local platforms="x" schedule="" is_thread=false media=()

  # Read stdin when the text is "-", omitted, or replaced by a leading option
  if [[ $# -eq 0 || "$1" == "-" || "$1" == --* ]]; then
    from_stdin=true
    [[ $# -gt 0 && "$1" == "-" ]] && shift
  else
    text="$1"
    shift
  fi

  while [[ $# -gt 0 ]]; do
    case "$1" in
      --platform) need_value "$@"; platforms="$2"; shift 2 ;;
      --schedule) need_value "$@"; schedule="$2"; shift 2 ;;
      --media) need_value "$@"; media+=("$2"); shift 2 ;;
      --thread) is_thread=true; shift ;;
      *) die "Unknown option: $1" ;;
    esac
  done
  [[ "$from_stdin" == false ]] || read_stdin_text

  local platform_json
  platform_json=$(build_platforms_json create "$text" "$is_thread" "$platforms" \
    ${media[@]+"${media[@]}"} </dev/null)

  local body="{\"platforms\":${platform_json}"
  if [[ -n "$schedule" ]]; then
    validate_schedule "$schedule"
    body+=",\"publish_at\":\"${schedule}\""
  fi
  body+="}"

  api POST "/social-sets/${SOCIAL_SET_ID}/drafts" -d "$body"
}

# Rebuilds the posts from the new text. Each post keeps the media_ids the draft
# has at the same position unless a --media option names that post.
cmd_edit_draft() {
  local draft_id="$1"
  validate_draft_id "$draft_id"
  local text="$2" from_stdin=false
  shift
  local platforms="x" is_thread=false media=()

  # Read stdin when the text is "-" or replaced by a leading option, as
  # create-draft does: neither may become the draft's text.
  [[ "$text" == "-" || "$text" == --* ]] && from_stdin=true
  [[ "$text" == --* ]] || shift

  while [[ $# -gt 0 ]]; do
    case "$1" in
      --platform) need_value "$@"; platforms="$2"; shift 2 ;;
      --media) need_value "$@"; media+=("$2"); shift 2 ;;
      --thread) is_thread=true; shift ;;
      *) die "Unknown option: $1" ;;
    esac
  done
  [[ "$from_stdin" == false ]] || read_stdin_text

  # The text and the options are checked before any draft request: a blank
  # text or a bad --media never reaches the draft.
  build_platforms_json create "$text" "$is_thread" "$platforms" \
    ${media[@]+"${media[@]}"} </dev/null >/dev/null
  local current platform_json
  current=$(api GET "/social-sets/${SOCIAL_SET_ID}/drafts/${draft_id}")
  platform_json=$(printf '%s' "$current" |
    build_platforms_json edit "$text" "$is_thread" "$platforms" ${media[@]+"${media[@]}"})

  api PATCH "/social-sets/${SOCIAL_SET_ID}/drafts/${draft_id}" \
    -d "{\"platforms\":${platform_json}}"
}

cmd_schedule_draft() {
  local draft_id="$1" when="$2"
  validate_draft_id "$draft_id"
  validate_schedule "$when"
  api PATCH "/social-sets/${SOCIAL_SET_ID}/drafts/${draft_id}" \
    -d "{\"publish_at\":\"${when}\"}"
}

cmd_delete_draft() {
  local draft_id="$1"
  validate_draft_id "$draft_id"
  api DELETE "/social-sets/${SOCIAL_SET_ID}/drafts/${draft_id}"
}

# --- Media ---

validate_media_id() {
  [[ "$1" =~ ^[0-9a-fA-F]{8}-([0-9a-fA-F]{4}-){3}[0-9a-fA-F]{12}$ ]] ||
    die "Invalid media ID: $1 (must be a UUID)"
}

# Prints a string field of the JSON object on stdin, or nothing.
json_field() {
  python3 -I -c '
import json, sys
v = json.load(sys.stdin).get(sys.argv[1])
print(v if isinstance(v, str) else "")
' "$1"
}

# Typefully takes letters, digits, "-", "_", "." and parentheses in a file
# name, and only these extensions; other characters become "_".
media_file_name() {
  local base="${1##*/}" name lower
  name=$(printf '%s' "$base" | LC_ALL=C tr -c 'A-Za-z0-9._()-' '_')
  lower=$(printf '%s' "$name" | LC_ALL=C tr 'A-Z' 'a-z')
  [[ "$lower" =~ \.(jpg|jpeg|png|webp|gif|mp4|mov|pdf)$ ]] ||
    die "Unsupported media file: $base (allowed: .jpg .jpeg .png .webp .gif .mp4 .mov .pdf)"
  printf '%s' "$name"
}

# PUTs the file to the presigned URL with no extra header: the signature
# covers none, and any header (Authorization included) gets a 403. The URL
# goes to curl on stdin (-K -), never in argv, where ps would show it. -q skips
# ~/.curlrc (which could add a header) and --globoff keeps "[" in a file name.
put_media_file() {
  local file="$1" url="$2" code rc=0
  [[ "$url" =~ ^https://[^[:space:]\"\\]+$ ]] || die "Unexpected upload URL from the API"
  code=$(printf 'url = "%s"\n' "$url" |
    curl -q -s --globoff -K - --connect-timeout 10 --max-time "$UPLOAD_MAX_TIME" \
    -w '%{http_code}' -o /dev/null -T "$file") || rc=$?
  case "$rc" in
    0) ;;
    28) die "Upload PUT timed out after ${UPLOAD_MAX_TIME}s; the media_id stays unused" ;;
    5|7|56) die "Upload PUT failed (curl exit $rc): a proxy or egress filter that blocks Typefully's S3 upload host causes this; the media_id stays unused" ;;
    *) die "Upload PUT failed (network error, curl exit $rc); the media_id stays unused" ;;
  esac
  [[ "$code" =~ ^2[0-9][0-9]$ ]] ||
    die "Upload PUT failed (HTTP $code). A 403 from a proxy means the S3 upload host is blocked; from S3 it means the request carried extra headers."
}

# Polls the media until Typefully has processed it; prints its status JSON.
wait_for_media() {
  local media_id="$1" response status deadline=$(( SECONDS + MEDIA_WAIT_SECONDS ))
  while :; do
    response=$(api GET "/social-sets/${SOCIAL_SET_ID}/media/${media_id}")
    status=$(printf '%s' "$response" | json_field status) || status=""
    case "$status" in
      ready) printf '%s' "$response"; return 0 ;;
      failed) die "Media $media_id failed processing: $response" ;;
    esac
    (( SECONDS < deadline )) ||
      die "Media $media_id is still '${status}' after ${MEDIA_WAIT_SECONDS}s; check it with get-media $media_id"
    sleep "$MEDIA_POLL_SECONDS"
  done
}

cmd_upload_media() {
  local file="$1" alt_text="" wait=true
  shift
  while [[ $# -gt 0 ]]; do
    case "$1" in
      --alt-text) need_value "$@"; [[ "$2" != --no-wait ]] || usage_error "--alt-text needs a value"
        alt_text="$2"; shift 2 ;;
      --no-wait) wait=false; shift ;;
      *) die "Unknown option: $1" ;;
    esac
  done
  [[ -f "$file" && -r "$file" ]] || die "Cannot read media file: $file"

  local name body response media_id upload_url
  name=$(media_file_name "$file")
  body=$(python3 -I -c '
import json, sys
d = {"file_name": sys.argv[1]}
if sys.argv[2]:
    d["alt_text"] = sys.argv[2]
print(json.dumps(d))
' "$name" "$alt_text")
  response=$(api POST "/social-sets/${SOCIAL_SET_ID}/media/upload" -d "$body")
  media_id=$(printf '%s' "$response" | json_field media_id) || media_id=""
  upload_url=$(printf '%s' "$response" | json_field upload_url) || upload_url=""
  validate_media_id "$media_id"
  put_media_file "$file" "$upload_url"

  if [[ "$wait" == true ]]; then
    # On stderr first: a failed status request below still leaves the ID.
    echo "Uploaded media $media_id; waiting for processing" >&2
    wait_for_media "$media_id"
  else
    printf '{"media_id":"%s"}' "$media_id"
  fi
}

cmd_get_media() {
  validate_media_id "$1"
  api GET "/social-sets/${SOCIAL_SET_ID}/media/$1"
}

usage_text() {
  cat <<'EOF'
Usage: typefully.sh <command> [args]

Commands:
  list-social-sets                         List social sets (accounts)
  list-drafts [status] [limit]             List drafts (status: draft|scheduled|planned|publishing|published|error)
  get-draft <draft_id>                     Get draft details
  create-draft <text> [options]            Create a draft (use "-" or omit text to read from stdin)
    --thread                               Treat text as thread (split on \n---\n)
    --platform <x,linkedin,...>            Platforms (default: x)
    --schedule <iso8601|next-free-slot|now>  Schedule the draft (iso8601 needs a timezone; now publishes)
    --media <n>=<media_id>[,<media_id>...] Attach media to post n (1-based; repeatable)
  edit-draft <draft_id> <text> [options]   Edit a draft (use "-" to read the text from stdin); each post keeps
                                         its media unless --media names it
    --thread                               Treat text as thread (split on \n---\n)
    --platform <x,linkedin,...>            Platforms (default: x)
    --media <n>=[<media_id>,...]           Replace post n's media; "<n>=" removes it
  upload-media <file> [options]            Upload an image, GIF, video or PDF; prints its media_id
    --alt-text <text>                      Alt text for the media
    --no-wait                              Do not wait until Typefully has processed it
  get-media <media_id>                     Get a media's processing status
  schedule-draft <draft_id> <when>         Schedule/publish (iso8601|next-free-slot|now)
  delete-draft <draft_id>                  Delete a draft

Environment:
  TYPEFULLY_API_KEY        API key (fallback: pass typefully/api-key)
  TYPEFULLY_SOCIAL_SET_ID  Social set ID (fallback: pass typefully/social-set-id, then auto-detect)
EOF
}

usage() { usage_text; exit 0; }

usage_error() { echo "Error: $*" >&2; usage_text >&2; exit 2; }

# Wrong argument counts fail before any request, so a stray flag such as
# --dry-run never reaches a write.
check_arg_count() {
  local cmd="$1" n="$2"
  case "$cmd" in
    list-social-sets) (( n == 0 )) ;;
    list-drafts) (( n <= 2 )) ;;
    get-draft|delete-draft) (( n == 1 )) ;;
    schedule-draft) (( n == 2 )) ;;
    edit-draft) (( n >= 2 )) ;;
    upload-media) (( n >= 1 )) ;;
    get-media) (( n == 1 )) ;;
    create-draft) return 0 ;;
    *) usage_error "Unknown command: $cmd" ;;
  esac || usage_error "wrong number of arguments for $cmd"
}

# An option that takes a value fails as a usage error when the value is
# missing or empty. Call as: need_value "$@" (with the option in $1).
need_value() {
  [[ $# -ge 2 && -n "$2" ]] || usage_error "$1 needs a value"
}

main() {
  [[ $# -lt 1 ]] && usage

  case "$1" in
    --help|-h) usage ;;
  esac

  local tool
  for tool in curl python3; do
    command -v "$tool" >/dev/null 2>&1 || die "'$tool' is required but not installed"
  done
  [[ -r "$POSTS_PY" ]] || die "Missing $POSTS_PY: copy it next to typefully.sh"

  # Command and argument checks come first: a typo never reads the key or
  # reaches the network.
  local cmd="$1"
  shift
  check_arg_count "$cmd" "$#"

  get_api_key

  # list-social-sets doesn't need social_set_id
  if [[ "$cmd" != "list-social-sets" ]]; then
    resolve_social_set_id
  fi

  case "$cmd" in
    list-social-sets) cmd_list_social_sets ;;
    list-drafts) cmd_list_drafts "$@" ;;
    get-draft) cmd_get_draft "$@" ;;
    create-draft) cmd_create_draft "$@" ;;
    edit-draft) cmd_edit_draft "$@" ;;
    schedule-draft) cmd_schedule_draft "$@" ;;
    delete-draft) cmd_delete_draft "$@" ;;
    upload-media) cmd_upload_media "$@" ;;
    get-media) cmd_get_media "$@" ;;
  esac
}

main "$@"
