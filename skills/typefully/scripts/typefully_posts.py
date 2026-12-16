"""Builds the Typefully v2 `platforms` object for typefully.sh.

Usage: python3 -I typefully_posts.py <mode> <text> <is_thread> <platforms> [<media>...]
  <mode>       "create" (stdin ignored) or "edit" (stdin must be the draft)
  <text>       the draft text; with is_thread "true", posts split on a --- line
  <platforms>  comma-separated platform names, already validated by the caller
  <media>      one per --media option: "<n>=<id>[,<id>...]", n is the 1-based
               post number; an empty id list clears that post's media
stdin: on edit, the current draft as returned by GET /drafts/{id}. An edit
whose draft is not a JSON object with a "platforms" object exits 1, so a bad
read never becomes a PATCH that drops media.

Each post keeps the media_ids its current version has at the same position on
the same platform, unless a --media option names that post. Prints the JSON
object for "platforms"; exits 2 with a message on stderr for a bad option, and 1
when no post holds any text, so a blank edit never clears a draft.
"""

import json
import re
import sys

UUID = re.compile(r"[0-9a-fA-F]{8}-(?:[0-9a-fA-F]{4}-){3}[0-9a-fA-F]{12}")
SEPARATOR = re.compile(r"(?:\r?\n|\\n)[ \t]*---[ \t]*(?:\r?\n|\\n)")


def fail(msg):
    print(f"Error: {msg}", file=sys.stderr)
    sys.exit(2)


def split_posts(text, is_thread):
    # A separator line is "---" between newlines; a literal backslash-n
    # (as in the documented double-quoted examples) counts as a newline.
    if not is_thread:
        return [text.strip()]
    return [p.strip() for p in SEPARATOR.split(text) if p.strip()]


def parse_media(specs, post_count):
    """Maps a 0-based post index to its explicit media_ids list."""
    out = {}
    for spec in specs:
        num, sep, ids = spec.partition("=")
        if not sep or not re.fullmatch(r"[1-9][0-9]{0,2}", num):
            fail(f"--media {spec!r}: expected <post number>=<media_id>[,<media_id>...]")
        idx = int(num) - 1
        if idx >= post_count:
            fail(f"--media {spec!r}: the draft has {post_count} post(s)")
        if idx in out:
            fail(f"--media: post {num} is named twice")
        media_ids = ids.split(",") if ids else []
        for m in media_ids:
            if not UUID.fullmatch(m):
                fail(f"--media {spec!r}: {m!r} is not a media_id (a UUID)")
        out[idx] = media_ids
    return out


def media_of(post):
    ids = post.get("media_ids") if isinstance(post, dict) else None
    if ids is None:
        return []
    if not isinstance(ids, list) or not all(isinstance(m, str) for m in ids):
        print("Error: the draft's media_ids are not a list of IDs; nothing was changed",
              file=sys.stderr)
        sys.exit(1)
    return ids


def current_posts(draft, platform):
    plat = (draft.get("platforms") or {}).get(platform) or {}
    posts = plat.get("posts") if isinstance(plat, dict) else None
    return posts if isinstance(posts, list) else []


def build_platform(platform, texts, media, draft):
    old = current_posts(draft, platform)
    posts = []
    for i, text in enumerate(texts):
        post = {"text": text}
        if i in media:
            ids = media[i]
        else:
            ids = media_of(old[i]) if i < len(old) else []
        if ids:
            post["media_ids"] = list(ids)
        posts.append(post)
    if len(texts) != len(old) and any(p.get("media_ids") for p in posts):
        print(f"Warning: {platform} had {len(old)} post(s), now {len(texts)}; media "
              "stays with the post at the same position, check it with get-draft",
              file=sys.stderr)
    for i in range(len(texts), len(old)):
        dropped = media_of(old[i])
        if dropped:
            print(f"Warning: {platform} post {i + 1} is removed with its media "
                  f"{', '.join(dropped)}", file=sys.stderr)
    return {"enabled": True, "posts": posts}


def read_draft():
    try:
        draft = json.loads(sys.stdin.read())
    except json.JSONDecodeError:
        draft = None
    if not isinstance(draft, dict) or not isinstance(draft.get("platforms"), dict):
        print("Error: could not read the draft's current posts; nothing was changed",
              file=sys.stderr)
        sys.exit(1)
    return draft


def main(argv):
    if len(argv) < 4 or argv[0] not in ("create", "edit"):
        fail("typefully_posts.py needs <create|edit> <text> <is_thread> <platforms>")
    mode, text, is_thread, platforms, specs = (argv[0], argv[1], argv[2] == "true",
                                               argv[3], argv[4:])
    draft = read_draft() if mode == "edit" else {}
    texts = split_posts(text, is_thread)
    if not any(texts):
        print("Error: No text provided; nothing was changed", file=sys.stderr)
        sys.exit(1)
    media = parse_media(specs, len(texts))
    out = {p: build_platform(p, texts, media, draft) for p in platforms.split(",")}
    print(json.dumps(out))


if __name__ == "__main__":
    main(sys.argv[1:])
