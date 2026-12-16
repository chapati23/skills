---
name: typefully
description: Create, schedule, list, edit, and delete drafts on Typefully. Supports single tweets, threads, multi-platform posts (X, LinkedIn, Threads, Bluesky, Mastodon), and image, GIF, video, or PDF uploads attached per post. Use when user wants to draft, schedule, or manage social media posts via Typefully.
compatibility: Requires network access to api.typefully.com (and to Typefully's S3 upload host for upload-media), curl, python3, and a TYPEFULLY_API_KEY (environment variable or pass typefully/api-key).
metadata:
  version: "1.4.0"
  origin: "https://github.com/gisk0/typefully-skill (canonical source moved to chapati23/skills)"
---

# Typefully Skill

Manage Typefully drafts via the v2 API.

## Setup

1. Set your API key via **one of**:
   - Environment variable: `export TYPEFULLY_API_KEY=your-key`
   - Password store: `pass insert typefully/api-key`
2. (Optional) Set your social set ID:
   - Environment variable: `export TYPEFULLY_SOCIAL_SET_ID=123456`
   - Password store: `pass insert typefully/social-set-id`
   - If not set, the script auto-detects (errors if multiple accounts exist — use `list-social-sets` to find yours)
3. Enable "Development mode" in Typefully **Settings → API** to see draft IDs in the UI.

## Script Usage

```bash
bash scripts/typefully.sh <command> [options]
```

### Commands

| Command | Description |
|---------|-------------|
| `list-drafts [status] [limit]` | List drafts. Status: `draft`, `scheduled`, `planned`, `publishing`, `published`, `error` (default: all). Limit default: 10, API maximum 50. |
| `create-draft <text> [--thread] [--platform x,linkedin,...] [--schedule <iso8601\|next-free-slot\|now>] [--media <n>=<media_id>[,...]]` | Create a draft. `--media` attaches media to post `n` (1-based) on every platform; repeat it for other posts. For threads, separate posts with `\n---\n`. Use `-`, omit the text, or start with an option to read from stdin; text that itself starts with `--` must come through stdin with `-`. Schedule times need a timezone; `now` publishes immediately. Default platform: x. |
| `get-draft <draft_id>` | Get a single draft with full details. |
| `edit-draft <draft_id> <text> [--thread] [--platform x,linkedin] [--media <n>=[<media_id>,...]]` | Replace the draft's text. Use `-` as the text, or start with an option, to read it from stdin; text that itself starts with `--` must come through stdin with `-`. A blank text is refused. Each post keeps the media it has at the same position on that platform (a warning names a platform whose post count changed, since media then may sit under different text); `--media <n>=<ids>` replaces post `n`'s media and `--media <n>=` removes it. A post that the new text drops loses its media, with a warning on stderr. If the draft cannot be read, nothing is changed. Other per-post settings (quote post, reply settings) are not carried over. |
| `upload-media <file> [--alt-text <text>] [--no-wait]` | Upload a `.jpg`, `.jpeg`, `.png`, `.webp`, `.gif`, `.mp4`, `.mov`, or `.pdf` file and print its media status JSON with the `media_id` once Typefully has processed it. It polls for about 120 s; the last status request can add up to 60 s, and the upload itself may take up to 600 s. `--no-wait` prints `{"media_id": ...}` right after the upload. |
| `get-media <media_id>` | Get a media's processing status (`processing`, `ready`, `failed`). |
| `schedule-draft <draft_id> <iso8601\|next-free-slot\|now>` | Schedule or publish a draft. |
| `delete-draft <draft_id>` | Delete a draft. |
| `list-social-sets` | List available social sets (accounts). |

### Examples

**Create a simple tweet draft:**

```bash
bash scripts/typefully.sh create-draft "Just shipped a new feature 🚀"
```

**Create a thread:**

```bash
bash scripts/typefully.sh create-draft "First tweet of the thread\n---\nSecond tweet\n---\nThird tweet" --thread
```

**Create a thread from stdin (for longer content):**

```bash
cat <<'EOF' | bash scripts/typefully.sh create-draft - --thread
First tweet of the thread\n---\nSecond tweet\n---\nThird tweet with the punchline
EOF
```

**Create cross-platform draft (X + LinkedIn):**

```bash
bash scripts/typefully.sh create-draft "Exciting update!" --platform x,linkedin
```

**Thread with images:**

```bash
# Uses jq. Stop on a failed upload: an empty ID would turn --media "1=$img1" into "1=", which clears
out1=$(bash scripts/typefully.sh upload-media chart.png --alt-text "Weekly volume chart") &&
  img1=$(printf '%s' "$out1" | jq -er .media_id) || exit 1
out2=$(bash scripts/typefully.sh upload-media demo.mp4) &&
  img2=$(printf '%s' "$out2" | jq -er .media_id) || exit 1
bash scripts/typefully.sh create-draft "Results are in\n---\nHere is the demo" --thread \
  --media "1=$img1" --media "2=$img2"
```

**Edit a draft's text without losing its images, and swap the image on post 2:**

```bash
bash scripts/typefully.sh edit-draft <draft_id> "New first post\n---\nNew second post" --thread --media "2=550e8400-e29b-41d4-a716-446655440000"
```

**Schedule a draft for a specific time:**

```bash
# Use a future time with a timezone; Typefully rejects past times
bash scripts/typefully.sh create-draft "Morning thoughts ☀️" --schedule "2027-03-01T09:00:00Z"
```

**Schedule to next free slot:**

```bash
bash scripts/typefully.sh schedule-draft <draft_id> next-free-slot
```

**List recent drafts:**

```bash
bash scripts/typefully.sh list-drafts draft 5
```

## Notes

- `publish_at: "now"` publishes immediately — use with caution
- `publish_at: "next-free-slot"` uses the user's Typefully queue schedule
- Thread posts are separated by a `---` line: real newlines, or a literal `\n---\n` as in the double-quoted examples above; other literal `\n` text is posted as typed
- The script outputs JSON; pipe through `jq` for formatting
- Each API request times out after 60 seconds (the `upload-media` file upload after 600); after a timed-out write, check the draft with `get-draft` or `list-drafts` before retrying
- A wrong argument count exits 2 before any request is sent
- All API errors surface meaningful messages (401, 404, 429, etc.)
- `upload-media` asks the API for a presigned upload URL, then PUTs the raw file there with no headers (the signature covers none). That PUT goes to Typefully's S3 bucket, not api.typefully.com: an egress filter or proxy that allows only the API host blocks it (curl exit 56 or a proxy 403), and the script stops with an error naming the S3 upload host. The unused `media_id` expires after an hour. An OpenClaw exec egress filter, for example, blocks this host until its allowlist names it.
- File names are sent with characters other than letters, digits, `-`, `_`, `.` and parentheses replaced by `_`.
- Set alt text at upload (`--alt-text`): Typefully copies it into the draft when the media is attached.
