#!/usr/bin/env python3
"""prune-memory analyzer — the MECHANICAL flagging pass.

Runs every heuristic that can be computed from flat .md files + git, with zero
recall telemetry. It FLAGS candidates; it never deletes or edits. The agent
reads the report, applies judgment (still-true? real-dup? hard-won gotcha?),
and gets human approval before any write.

Usage:
    python3 analyze.py [MEMORY.md-or-memory-dir] [--overlap 0.55] [--provenance-missing]

With no path arg it auto-discovers ~/.claude/projects/*/memory/MEMORY.md
(errors if there is more than one — pass the right one explicitly).
"""
import glob
import os
import re
import subprocess
import sys
from collections import defaultdict

# ---- gates (Claude Code loads first 200 lines OR first 25KB of MEMORY.md) ----
BYTE_CAP = 24985          # ~24.4 KiB context-load cap
LINE_CAP = 200            # 200-line context-load cap (the other gate)
PER_LINE_CAP = 180        # hard cap per index line, UTF-8 bytes
PROJECT_STALE_DAYS = 30   # project_* snapshots rot fast

STOP = set("""a an the to of in on for and or is are was were be by with via not no
into out up down at as it its this that these those if then else when from per
use uses used using do does did don dont can cant will wont via vs etc only each
new old set get run runs ran needs need stay keep keeps your you i my our we
over before self also same just like one two via per any all how why what when""".split())

# Matches both the legacy link form `- [x.md](x.md) — hook` (group 1, other
# projects still use it) and the bare-stem form `- f_x — hook` (group 2).
ENTRY_RE = re.compile(r"^- (?:\[[^\]]*\]\(([^)]+?)\)|([A-Za-z0-9][\w.-]*))\s*(?:—|--|-)?\s*(.*)$")
SNAPSHOT_RE = re.compile(r"\bPR\s*#\d+\b.*\bmerged\b|\bmerged\b.*\bPR\s*#\d+", re.I)
RELDATE_RE = re.compile(r"\b(yesterday|today|tomorrow|last week|next week|recently|currently|for now|soon|in flight|wip|in progress)\b", re.I)


def resolve(argpath):
    if argpath:
        p = os.path.expanduser(argpath)
        if os.path.isdir(p):
            p = os.path.join(p, "MEMORY.md")
        if not os.path.isfile(p):
            sys.exit(f"not found: {p}")
        return p
    cands = glob.glob(os.path.expanduser("~/.claude/projects/*/memory/MEMORY.md"))
    if not cands:
        sys.exit("no MEMORY.md found under ~/.claude/projects/*/memory/ — pass a path")
    if len(cands) > 1:
        sys.exit("multiple MEMORY.md found — pass the right one:\n  " + "\n  ".join(cands))
    return cands[0]


def tokens(text):
    return {t for t in re.split(r"[^a-z0-9]+", text.lower()) if len(t) >= 3 and t not in STOP}


def name_tokens(fn):
    # filename tokens minus the type prefix (reference_/feedback_/project_/user_)
    stem = fn[:-3] if fn.endswith(".md") else fn
    parts = stem.split("_")
    if parts and parts[0] in ("reference", "feedback", "project", "user"):
        parts = parts[1:]
    return [p for p in parts if p and p not in STOP]


def git_created(memdir, fn):
    try:
        out = subprocess.run(
            ["git", "-C", memdir, "log", "--diff-filter=A", "--format=%as", "-1", "--", fn],
            capture_output=True, text=True, timeout=10,
        )
        return out.stdout.strip() or None
    except Exception:
        return None


def days_since(datestr, today):
    try:
        import datetime
        d = datetime.date.fromisoformat(datestr)
        return (today - d).days
    except Exception:
        return None


def main():
    args = [a for a in sys.argv[1:]]
    overlap = 0.55
    list_missing = "--provenance-missing" in args
    if list_missing:
        args.remove("--provenance-missing")
    if "--overlap" in args:
        i = args.index("--overlap")
        overlap = float(args[i + 1])
        del args[i:i + 2]
    mem = resolve(args[0] if args else None)
    memdir = os.path.dirname(mem)
    is_codex_memory = os.path.expanduser(mem).startswith(
        os.path.expanduser("~/.codex/memories/")
    )

    raw = open(mem, "rb").read()
    lines = raw.decode("utf-8").split("\n")

    entries = []  # (filename, hook, full_line, byte_len)
    for ln in lines:
        m = ENTRY_RE.match(ln)
        if m:
            fn = m.group(1) or m.group(2)
            if not fn.endswith(".md"):
                fn += ".md"
            entries.append((fn, m.group(3).strip(), ln, len(ln.encode("utf-8"))))

    indexed = {e[0] for e in entries}
    on_disk = {os.path.basename(p) for p in glob.glob(os.path.join(memdir, "*.md"))} - {"MEMORY.md"}

    # backlink graph + dangling-link detection. [[links]] use the `name:`
    # frontmatter slug (often hyphenated), NOT the filename (underscored), so
    # resolving a link to a file needs the frontmatter — a naive exists() check
    # false-positives on every hyphenated slug.
    def norm(s):
        return s.lower().replace("-", "_").removesuffix(".md")

    name_re = re.compile(r"^name:\s*(.+?)\s*$", re.M)
    # normalized link target -> the filenames it names (filename stem or name: slug)
    resolves = defaultdict(set)
    for p in glob.glob(os.path.join(memdir, "*.md")):
        base = os.path.basename(p)
        if base == "MEMORY.md":
            continue
        resolves[norm(base)].add(base)
        try:
            head = open(p, encoding="utf-8").read()[:600]
        except Exception:
            continue
        nm = name_re.search(head)
        if nm:
            resolves[norm(nm.group(1))].add(base)

    backlinks = defaultdict(set)  # canonical filename -> referrer filenames
    dangling = []        # (referrer, raw_target)
    linkre = re.compile(r"\[\[([a-z0-9_\-]+)\]\]", re.I)
    for p in glob.glob(os.path.join(memdir, "*.md")):
        base = os.path.basename(p)
        if base == "MEMORY.md":
            continue
        try:
            body = open(p, encoding="utf-8").read()
        except Exception:
            continue
        for tgt in linkre.findall(body):
            # Store the backlink under the file the link resolves to, so a link
            # written as a name: slug is found when section [7] looks up the
            # target by its filename. The dangling check uses the same map.
            targets = resolves.get(norm(tgt))
            if not targets:
                dangling.append((base, tgt))
                continue
            for target in targets:
                backlinks[target].add(base)

    def bl(fn):
        return sorted(backlinks.get(fn, set()) - {fn})

    print("=" * 72)
    print(f"MEMORY.md: {mem}")
    print("=" * 72)

    # ---- 1. size gates ----
    nbytes, nlines, nent = len(raw), len(lines), len(entries)
    byte_pct = 100 * nbytes / BYTE_CAP
    line_pct = 100 * nlines / LINE_CAP
    binding = "BYTES" if byte_pct >= line_pct else "LINES"
    if is_codex_memory:
        print("\n[0] SCOPE")
        print("    Codex memory path detected.")
        print("    Claude size gates below are advisory only for this path; do not")
        print("    directly rewrite Codex MEMORY.md from an agent session.")
        print("    Use ~/.codex/memories/extensions/ad_hoc/notes/ for update notes.")

    print(f"\n[1] SIZE  (binding gate: {binding})")
    print(f"    bytes {nbytes}/{BYTE_CAP}  ({byte_pct:.0f}%)   headroom {BYTE_CAP - nbytes}")
    print(f"    lines {nlines}/{LINE_CAP}  ({line_pct:.0f}%)   headroom {LINE_CAP - nlines}")
    print(f"    entries: {nent}   files on disk: {len(on_disk)}")
    if not is_codex_memory and (byte_pct >= 90 or line_pct >= 90):
        print("    ** AT/NEAR CAP — prune before adding more **")
    elif is_codex_memory and (byte_pct >= 90 or line_pct >= 90):
        print("    Claude cap exceeded, but this is Codex generated state; no")
        print("    direct-prune warning emitted for Codex MEMORY.md.")

    # ---- 2. shorten candidates (lines > 180 bytes) ----
    over = sorted([e for e in entries if e[3] > PER_LINE_CAP], key=lambda e: -e[3])
    print(f"\n[2] SHORTEN  ({len(over)} lines > {PER_LINE_CAP}B — hook-only trims, zero info loss)")
    for fn, hook, _, b in over:
        print(f"    {b}B (+{b - PER_LINE_CAP})  {fn}")

    # ---- 3. orphans (must be zero after a clean prune) ----
    miss = sorted(indexed - on_disk)
    unidx = sorted(on_disk - indexed)
    print(f"\n[3] ORPHANS + DANGLING LINKS")
    print(f"    indexed-but-missing : {miss or 'none'}")
    print(f"    on-disk-but-unindexed: {unidx or 'none'}")
    if dangling:
        print(f"    dangling [[links]] to deleted/unknown targets ({len(dangling)}) — repoint or remove:")
        for ref, tgt in sorted(set(dangling)):
            print(f"      {ref}  →  [[{tgt}]]")
    else:
        print(f"    dangling [[links]]   : none")

    # ---- 4. filename-prefix clusters (>=3 share a topic token -> merge review) ----
    tok2files = defaultdict(list)
    for fn, *_ in entries:
        for t in name_tokens(fn):
            tok2files[t].append(fn)
    clusters = {t: fs for t, fs in tok2files.items() if len(fs) >= 3}
    print(f"\n[4] PREFIX CLUSTERS  ({len(clusters)} topic tokens shared by >=3 entries — review for merge)")
    for t, fs in sorted(clusters.items(), key=lambda kv: -len(kv[1])):
        print(f"    '{t}' x{len(fs)}: {', '.join(sorted(fs))}")

    # ---- 5. near-duplicate hook pairs (token overlap >= threshold) ----
    toks = {fn: tokens(hook) | set(name_tokens(fn)) for fn, hook, *_ in entries}
    pairs = []
    fns = [e[0] for e in entries]
    for i in range(len(fns)):
        for j in range(i + 1, len(fns)):
            a, b = fns[i], fns[j]
            ta, tb = toks[a], toks[b]
            if not ta or not tb:
                continue
            jac = len(ta & tb) / len(ta | tb)
            if jac >= overlap:
                pairs.append((jac, a, b))
    pairs.sort(reverse=True)
    print(f"\n[5] NEAR-DUP PAIRS  (Jaccard >= {overlap} on hook+name tokens — TUNABLE; community ~0.6 = supersede)")
    if not pairs:
        print("    none")
    for jac, a, b in pairs[:25]:
        print(f"    {jac:.2f}  {a}  <>  {b}")

    # ---- 6. stale / snapshot signals (type-aware) ----
    import datetime
    try:
        today = datetime.date.fromisoformat(os.environ.get("PRUNE_TODAY", "")) if os.environ.get("PRUNE_TODAY") else datetime.date.today()
    except Exception:
        today = datetime.date.today()
    print(f"\n[6] STALE / SNAPSHOT SIGNALS  (project_* rots ~{PROJECT_STALE_DAYS}d; feedback_*/user_* barely; reference_* on external change)")
    flagged = False
    for fn, hook, _, _ in entries:
        why = []
        if SNAPSHOT_RE.search(hook):
            why.append("PR-merged snapshot shape")
        if RELDATE_RE.search(hook):
            why.append("relative-date/in-flight wording")
        if fn.startswith("project_"):
            created = git_created(memdir, fn)
            age = days_since(created, today) if created else None
            if age is not None and age > PROJECT_STALE_DAYS:
                why.append(f"project_* {age}d old (created {created})")
        if why:
            flagged = True
            print(f"    {fn}: {'; '.join(why)}")
    if not flagged:
        print("    none")

    # ---- 7. backlinks for deletion safety ----
    print(f"\n[7] BACKLINK TARGETS  (repoint these [[links]] BEFORE deleting/merging the target)")
    any_bl = False
    for fn, *_ in entries:
        refs = bl(fn)
        if refs:
            any_bl = True
            print(f"    {fn}  <-  {', '.join(refs)}")
    if not any_bl:
        print("    no internal [[links]] found")

    # ---- 8. provenance (feedback/project entries) ----
    # SCOPE BOUNDARY - do not extend past it. This section judges STRUCTURE only:
    # is there exactly one provenance line, and does it carry a value. Whether that
    # value is truthful, meaningful or still current is CONTENT, which Step 2 judges.
    # FORMAT rules the contract states outright (exactly one line, a non-empty value,
    # an absolute date on Incident:) are structure and belong here. The test is
    # whether a rule is decidable from the text alone without judging its substance.
    # while reading the body of every flagged candidate. `Source: TODO` passes here
    # by design. Four review rounds were spent widening this predicate; the boundary
    # is written down so a fifth is not.
    # At most 3 leading spaces: 4+ is an indented code block, not a paragraph, so a
    # `Source:` line there is example code rather than the entry's own provenance.
    PROV_RE = re.compile(
        r"^ {0,3}\*{0,2}(?P<label>Incident|Source|Provenance)\*{0,2}\s*:(?P<val>.*)$",
        re.M | re.I,
    )
    TYPE_RE = re.compile(r"^\s*type\s*:\s*([A-Za-z]+)", re.M)
    DATE_RE = re.compile(r"\b(\d{4})-(\d{2})-(\d{2})\b")

    def has_real_date(value):
        """A digit shape is not a date: 2026-99-99 matches the pattern but is not one."""
        import datetime as _dt
        for y, m, d in DATE_RE.findall(value):
            try:
                _dt.date(int(y), int(m), int(d))
                return True
            except ValueError:
                continue
        return False
    PREFIX_RE = re.compile(r"^(feedback|project|f|p)_")
    # Handle every CommonMark fence form, not just unindented triple backticks:
    # backticks OR tildes, 3 or more, indented up to 3 spaces. A regex per variant
    # is how this grew a bug; scan fence state per line instead.
    FENCE_OPEN = re.compile(r"^ {0,3}(?P<ch>`{3,}|~{3,})")

    def strip_fences(text):
        out, fence = [], None
        for line in text.split("\n"):
            m = FENCE_OPEN.match(line)
            if fence is None:
                if m:
                    fence = m.group("ch")
                    continue
                out.append(line)
            elif (m and m.group("ch")[0] == fence[0]
                  and len(m.group("ch")) >= len(fence)
                  and not line[m.end():].strip()):
                fence = None  # closing fence carries no info string
        return "\n".join(out)

    def fm_split(body):
        """(frontmatter, body-after-frontmatter)"""
        if not body.startswith("---"):
            return "", body
        end_fm = body.find("\n---", 3)
        return ("", body) if end_fm == -1 else (body[3:end_fm], body[end_fm + 4:])

    def prov_scan(body):
        # Body only: a `source:` key in frontmatter is metadata, not provenance.
        # Outside fences: a fenced example is not the entry's own provenance.
        _, text = fm_split(body)
        outside = [
            (m.group("label").lower(), m.group("val").strip(" *\t"))
            for m in PROV_RE.finditer(strip_fences(text))
        ]
        # Count what the fences swallowed too. An entry whose only provenance-shaped
        # line sits inside a fence is malformed per SKILL.md, not a legacy entry that
        # never had provenance — dropping the signal hid it in the migration count.
        fenced = max(0, len(PROV_RE.findall(text)) - len(outside))
        return outside, fenced

    eligible_n = 0
    malformed, missing, unreadable = [], [], []
    for fn, *_ in entries:
        try:
            body = open(os.path.join(memdir, fn), encoding="utf-8").read()
        except Exception:
            # Matches the broader guard the other file scans use. A legacy non-UTF-8
            # entry raises UnicodeDecodeError, which is not an OSError, and would
            # otherwise abort the whole analyzer instead of skipping one entry.
            # Report only if the file actually exists: an entry naming a file that
            # is not on disk is an orphan, already reported by section [3], and the
            # index parser also yields fragments from bundled `a · b · c` lines.
            # An existing-but-undecodable file is the real unreadable case, and we
            # cannot claim it is exempt because we could not read its type.
            if os.path.exists(os.path.join(memdir, fn)):
                unreadable.append(fn)
            continue
        # Type comes from frontmatter where present (the documented format); the
        # filename prefix is only a fallback for stores using that convention.
        fm, _ = fm_split(body)
        mt = TYPE_RE.search(fm)
        if mt:
            if mt.group(1).lower() not in ("feedback", "project"):
                continue
        elif not PREFIX_RE.match(fn):
            continue
        eligible_n += 1
        pairs, fenced = prov_scan(body)
        filled = [(lab, v) for lab, v in pairs if v]
        if len(pairs) == 1 and len(filled) == 1:
            lab, val = filled[0]
            # Incident: is specified as carrying an absolute date; Source: is not.
            # A relative date ("today", "last week") is exactly the rot the rule
            # exists to prevent, and it cannot identify the event later.
            if lab == "incident" and not has_real_date(val):
                malformed.append((fn, "Incident: carries no valid absolute date (YYYY-MM-DD)"))
            continue
        if not pairs:
            if fenced:
                malformed.append(
                    (fn, f"provenance only inside a code fence ({fenced} line(s))")
                )
            else:
                missing.append(fn)
        elif not filled:
            malformed.append((fn, f"{len(pairs)} provenance line(s), none carrying a value"))
        elif len(filled) > 1:
            malformed.append((fn, f"{len(filled)} provenance lines (need exactly one)"))
        else:
            malformed.append((fn, f"{len(pairs)} provenance lines, {len(pairs) - len(filled)} empty"))

    print("\n[8] PROVENANCE  (feedback/project: exactly one Incident:/Source:/Provenance:, with a value)")
    for fn in unreadable:
        print(f"    {fn}: unreadable")
    if malformed:
        for fn, why in malformed:
            print(f"    {fn}: {why}")
        print(f"    -> {len(malformed)} malformed. Reshape: read the body and repair the line.")
        print("       Never invent an incident; use Source:, or mark the origin unknown.")
    else:
        print("    malformed: none")
    if missing:
        print(f"    missing: {len(missing)} of {eligible_n} eligible entries carry no provenance line.")
        print("       These predate the provenance rule. This is a ONE-TIME MIGRATION, not a")
        print("       per-run finding - do not pull it into the triage. Backfill opportunistically")
        print("       when a prune touches an entry for its own reasons.")
        if list_missing:
            for fn in missing:
                print(f"         {fn}")
        else:
            print("       Run with --provenance-missing to list them.")

    print("\n" + "=" * 72)
    print("NEXT: agent reads candidate BODIES, applies judgment (still true? real")
    print("dup? hard-won gotcha?), presents triage for approval. Script never deletes.")
    print("=" * 72)


if __name__ == "__main__":
    main()
