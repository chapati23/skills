# German Reporting And Import Notes

These notes are for operating CoinTracking in a Germany-focused workflow. They are not tax advice. Confirm current tax assumptions with CoinTracking's live Germany report docs and a qualified tax advisor.

## German UI Labels

| German | English |
|---|---|
| Typ | Type |
| Kauf | Buy / amount received |
| Verkauf | Sell / amount sent |
| Gebühr | Fee |
| Börse | Exchange / wallet |
| Gruppe | Group |
| Kommentar | Comment |
| Datum | Date |
| Einzahlung | Deposit |
| Auszahlung | Withdrawal |
| Sonstige Gebühr | Other Fee |
| Sonstige Einnahme | Other Income |

## Germany-Focused Checks

CoinTracking docs describe Germany reports as typically using FIFO and a one-year holding-period distinction, and classify income separately from private sale gains. Treat these as report-configuration checks, not legal conclusions.

Before trusting a German report:

- confirm country is Germany
- confirm tax year or custom date range
- confirm report currency, usually EUR
- confirm accounting method and whether depot separation is enabled
- confirm liquidity-pool/mining settings
- confirm previous trades are included where needed for cost basis
- inspect all report warnings before reading the tax number as actionable

## Unclaimed Rewards

The letter of the German Federal Ministry of Finance of 6 March 2025 on crypto assets (margin number 48a) accepts the claim as the time of receipt for passive staking during the year. It also says that rewards not yet claimed count at the end of the calendar year at the latest. The letter binds the tax offices, not the courts. List unclaimed rewards at year end with amount and value, and let the user or their tax advisor decide.

## CoinTracking CSV Import Format

For manual CoinTracking imports, use 16 quoted columns with German field names:

```csv
"Typ","Kauf","Cur.","Verkauf","Cur.","Gebühr","Cur.","Börse","Gruppe","Kommentar","Datum","From Address","To Address","Tx Hash","Sell From Address","Sell To Address"
"Staking","0.50000000","ETH","","","","","ETH Ledger","Rewards","Staking reward","01.01.2026 10:00:00","","","0x0000000000000000000000000000000000000000000000000000000000000000","",""
"Einzahlung","100.00000000","USDC","","","","","BASE Wallet","Bridge","Bridge from Arbitrum","01.01.2026 10:30:00","","","0x0000000000000000000000000000000000000000000000000000000000000000","",""
"Trade","0.50000000","ETH","1000.00000000","EUR","5.00000000","EUR","Coinbase","","Buy ETH","01.01.2026 10:00:00","","","","",""
```

Rules:

- keep all 16 columns
- quote all values
- use `DD.MM.YYYY HH:MM:SS`
- use Berlin local time for CoinTracking dates
- leave missing fields as empty quoted strings, not omitted columns
- deposits fill `Kauf` and first `Cur.`
- withdrawals fill `Verkauf` and second `Cur.`
- trades fill both buy and sell sides
- include full transaction hash where available

Python writer pattern:

```python
import csv

headers = ["Typ","Kauf","Cur.","Verkauf","Cur.","Gebühr","Cur.","Börse","Gruppe","Kommentar","Datum","From Address","To Address","Tx Hash","Sell From Address","Sell To Address"]
with open("cointracking-import.csv", "w", newline="", encoding="utf-8-sig") as handle:
    writer = csv.writer(handle, quoting=csv.QUOTE_ALL)
    writer.writerow(headers)
    writer.writerow(["Staking","0.50000000","ETH","","","","","ETH Ledger","Rewards","Reward","01.01.2026 10:00:00","","","0x...", "", ""])
```

## Timezone Gotcha

CoinTracking dates are local account/UI time. For a Germany workflow this is Europe/Berlin:

- CET winter: UTC+1
- CEST summer: UTC+2

On-chain explorers usually show UTC. Near midnight, a transaction can appear on-chain on the previous UTC date while CoinTracking shows the next Berlin date. When matching CoinTracking exports to on-chain data, compare timestamps with at least a two-hour timezone allowance plus normal bridge/exchange delays.

Python pattern:

```python
from datetime import datetime, timezone
from zoneinfo import ZoneInfo

ct_dt = datetime.strptime(ct_date, "%d.%m.%Y %H:%M:%S").replace(tzinfo=ZoneInfo("Europe/Berlin"))
ct_utc = ct_dt.astimezone(timezone.utc)
```

## Number Format Gotcha

CoinTracking exports may use different number formats:

| Export source | Example | Interpretation |
|---|---:|---:|
| Trade table / many English exports | `1058.72` | dot decimal |
| German-style double-entry or enter-coins exports | `1.058,72` | dot thousands, comma decimal |
| Explorer exports | `1,058.72` | comma thousands, dot decimal |

Always spot-check parsed numbers before doing bulk math. If expected values around 1,000 become 100,000,000-scale numbers, the parser is corrupting decimal separators.

## German Workflow Cautions

- Same-wallet transfers should not reset acquisition history in the report, but they must be represented cleanly.
- Foreign currency conversions need trade entries; otherwise purchase pools can be empty.
- Missing purchases can create zero-cost assumptions and inflated taxable gains.
- LP interactions, derivatives, futures, donations, theft/loss, and business activity can be nuanced; escalate instead of guessing.
