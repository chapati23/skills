# Report template

Use this shape for every FOMO DD report. Keep sections in this order. Put
numbers in tables, not prose. Every claim carries its source: a URL, an API
endpoint, a transaction hash, or the tool name plus date.

```markdown
# FOMO DD: <symbol or @handle> (<chain>)

**Verdict:** CLEAN | CAUTION | AVOID | UNVERIFIED
**One line:** <the single most decision-relevant finding>
**Investigated:** <UTC date>  **Subject:** <address or handle, full, copyable>

## Identity

| Field | Value | Source |
| --- | --- | --- |
| FOMO handle / id | | |
| Solana wallet | | |
| EVM wallet | | |
| X account | | |
| Token contract / mint | | |
| Launchpad, graduated | | |

## Checklist

| # | Check | Status | Value | Source |
| --- | --- | --- | --- | --- |
| T1 or U1 | ... | PASS / FAIL / UNKNOWN | ... | ... |

## Key findings

- <finding with number and source>
- <finding with number and source>

## Red flags

- <flag, why it matters, evidence>

## What remains unknown

- <check> could not run because <reason: blocked domain, no API key, data not
  indexed, explorer behind challenge>.

## Coverage

Tools used: <list>. Tools unavailable: <list and reason>. API credits spent:
<CU if the FomoScan API was used>.

## Links

- fomo.family page
- Explorer pages for wallets, token, pool
- Thesis feed
```

Rules:

- The verdict follows the grading rules in `checklist.md`. Do not soften a
  capped verdict because the rest looks fine.
- Print full addresses once in the Identity table so the user can copy them.
  Elsewhere, shortened forms are fine.
- Quote `netUsd` as "net cash flow", never as "profit".
- Do not recommend a position size or a price target. If the user asks,
  restate the evidence and leave the decision with them.
