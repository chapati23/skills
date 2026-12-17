# CoinTracking Documentation Index

This index summarizes the CoinTracking docs researched when creating the skill. Use it to decide which live article to reopen. The docs can change, so verify important UI labels or tax settings live.

## Quick Start

- Quick Start Guide: https://cointracking.info/quick-start-guide
  - Import transactions first; API import is recommended for regular syncing, CSV and manual imports are alternatives.
  - Portfolio overview relies on Dashboard, Current Balance, Balance by Exchange/Wallet, and timeline reports.
  - Validate before tax reporting with Balance Check, Missing Transactions, Duplicate Transactions, and Account Validation.
  - Generate tax reports only after import and validation issues are resolved.

## Import

Category: https://cointracking.freshdesk.com/en/support/solutions/29000034102

- Getting Started
  - How to Enter Transactions into CoinTracking: API, CSV, or manual entry; remember fees.
  - API Live Data Overview - Wallets and Exchanges: reported balances from API/blockchain jobs; useful for live balance comparison.
  - API security instructions.
  - Changes to the Free Plan.
- Exchange setup and restrictions
  - Exchange - Setup & Integration folder: Coinbase, Bitpanda, KuCoin, OKX, CSV import issues, IP allowlisting, exchange requests.
  - Exchange Restrictions folder: Bitget, Bybit, KuCoin, MEXC, OKX, Poloniex restrictions.
  - Binance folder: Binance API, FAQ, restrictions, legacy missing data, Binance US.
- Blockchain / Wallet setup
  - MetaMask/Web3/Trust import.
  - Blockchain Importer.
  - Liquidity Pool/Mining import.
  - Wallet import issues.
- Custom Importer
  - Mandatory custom importer data.
  - Exchange/wallet-specific CSV mapping articles.
- Import How Tos
  - API Import Issues: click `Check Now`, recreate jobs when needed, verify permissions, watch warnings, use CSV/manual fallback.
  - How to Create and Delete an API Job: keep default trade type settings, usually skip fiat deposits/withdrawals, use labels and start dates.
  - How to Set a Start Date: prevents old API/blockchain transactions from re-importing.
  - Reoccurring Duplicate Transactions: duplicate TX IDs can be zeroed/deleted and blocked with start dates.
  - Entering deposits/withdrawals/transfers, entering fees, editing/deleting transactions.

## Analysis

Category: https://cointracking.freshdesk.com/en/support/solutions/29000034135

- Portfolio
  - Current Balance.
  - Balance by Exchange.
  - Balance by Currency.
  - Daily Balance.
  - Coins by Exchange.
- Transactions
  - Trade List page.
  - Fees handling.
  - Value at Transaction.
  - Trade Statistics / Trade Analysis / Number of Trades.
  - Double-Entry List: transaction-level ledger; exports as CSV/Excel/PDF; detailed mode includes balance impact/delta.
- Gains and Tax
  - Realized and Unrealized Gains Report.
  - Tax-privileged Coins.
  - Roll Forward / Audit Report.
  - Negative or Low Average Purchase Price.
- Checks
  - Balance Check: compares reported vs calculated balances; start with orange or large differences, then read every account (`workflows.md`, "Balance And Price Check").
  - Duplicate Transactions: caused by overlapping imports or repeated transaction IDs; review source before deletion.
  - Validate Transactions: errors/warnings/notices for invalid tickers, future dates, missing amounts, trailing spaces, inconsistent values.
  - Missing Transactions Report: pairs withdrawals/deposits by amount and time; match window defaults around -24h to +48h and amount tolerance near 95%.
  - Transaction Flow Report: useful for negative purchase pools and tax warnings.

## Data Validation

Category: https://cointracking.freshdesk.com/en/support/solutions/29000034133

- Getting Started
  - READ FIRST: General account imbalances: import all sources, compare real balances, remove duplicates, import all wallets, fix fees/tickers, understand tax warnings, use missing transactions and validation tools.
  - How to validate my account: compare API Live Data with Balance by Exchange, fix manual balances, then run Validate Transactions, Duplicate Transactions, Missing Transactions, and transaction flow reports.
  - How to Remove and Prevent the Re-Import of Spam Tokens: verify on explorer, set start dates, delete spam entries, use Spam Center.
  - Spam Center: potential spam is blocked by default; mark legitimate tokens as Not Spam; mark unwanted tokens as Spam from transactions.
- Token Specific Adjustments
  - Edit asset value manually.
  - Lost/stolen/delisted coins.
  - Migrations/rebrandings.
  - Correct ticker identification/renaming.
  - NFTs and custom prices.
- Transaction Types & Manual Adjustments
  - DE-counterpart prices.
  - Closed exchange or missing wallet data.
  - Margin/derivatives/futures fees.
  - Bot/casino trades.
  - Trade groups.
  - Staking, masternodes, vaults, wrapped/cross-chain/bridged coins, loans, friend transfers.
  - Transaction type examples and transaction types.
- Wrong Balances
  - Balance by Exchange differs from API Live Data because reported balances and imported/calculated transaction balances are separate.
  - Depot/lot separation.
  - Negative fiat balances.
  - Unrealistic dashboard balances.
  - Wrong or negative coin/fiat values.

## Tax Reports And Gains

Category: https://cointracking.freshdesk.com/en/support/solutions/29000034123

- Tax Report: configure country, currency, method, tax year/date range, filters, previous trades, depot separation, grouping, and report generation.
- Warnings In The Capital Gains Report: missing purchase/cost basis can lead to zero-cost assumptions and inflated gains; purchases should be Trades, not Deposits.
- Purchase Pool warnings and Margin Loss Delta.
- Foreign Currencies: foreign currency conversions need Trade entries to fill purchase pools.
- Country-specific report guides: Germany, Austria, US, UK, Spain, Belgium, Canada, New Zealand, Denmark, Finland, India, Italy, Australia, etc.
- Guide on individual tax reports: country-specific reports exist; unsupported countries use the General Tax Report with configurable methods.
- Germany guide: report settings include accounting method, depot separation, LP treatment, tax year, and report sections; Germany guidance in docs describes one-year holding-period exemption and typically FIFO.
- Tax Report page warnings: fix `Reports -> Checks` before final report; warnings can cause highest-gain assumptions.
- WISO / ELSTER / KAP+SO exports for German reporting when needed.

## How-To Guides

Category: https://cointracking.freshdesk.com/en/support/solutions/29000035544

- Bulk Delete transactions.
- Bulk Edit exchange name, trade group, comment, trade type, overwrite coins, adjust trade time, set price per unit, convert to NFT.

## Backup And Export

- Create backup, restore or export account data: https://cointracking.freshdesk.com/en/support/solutions/articles/29000031008-create-backup-restore-or-export-your-account-data
  - Back up before major changes.
  - Backups do not include API jobs or custom prices.
  - Transaction CSV export from Transactions can restore basic data later, but may not include Trade IDs.
