# Connect to CoinTracking MCP

CoinTracking provides read-only access to account data through its MCP server at `https://mcp.cointracking.info/mcp`.
It uses Streamable HTTP and browser OAuth. The browser account that approves
access is the account the client can read. Check the account before selecting
**Allow access**. No CoinTracking API key is required. [CoinTracking setup guide](https://main.cointracking.info/product/mcp)

## Register the client

- **Codex CLI** — Run `codex mcp add cointracking --url https://mcp.cointracking.info/mcp`.
  Complete the browser sign-in. If sign-in does not start or the existing entry
  needs authorization, run `codex mcp login cointracking`.
- **Claude Code** — Run `claude mcp add --transport http --scope user cointracking https://mcp.cointracking.info/mcp`
  for access across projects. Open `/mcp`, select `cointracking`, and authenticate.
- **Other compatible clients** — Add the same URL as a remote Streamable HTTP
  server with OAuth. Follow the sign-in flow in the client that will run the skill.

An unauthenticated MCP initialization returns HTTP 401 with `missing_token`.
The server advertises `read_portfolio` and `read_tax`. Use the client's OAuth
flow to handle credentials. [OAuth resource metadata](https://mcp.cointracking.info/.well-known/oauth-protected-resource)

## Verify and use the connection

Inspect the tools exposed by the connected client. If necessary, start a fresh
session after registration. Call `read_me_first` once for the server conventions.
It returns no user data and serves as a connection check. For an account task,
call `get_account` next for currency, time zone and calculation status.
Registration or public OAuth discovery alone does not verify account access.

Use `list_transactions` for counterpart searches. Set `from_date` and `to_date`
in the account's time zone. Filter by `coins` and `accounts` when known.
Check both legs and fees. A missing price means the value is unknown.

Use `get_portfolio` for holdings and gains, `get_portfolio_history` for historical
closing values, and `check_data_health` for discrepancies and missing buys.
Use `get_tax_reports` to read an existing report. A locked report can omit its
figures. Report that limitation if it affects the answer. [Documented capabilities and plan limits](https://main.cointracking.info/product/mcp)

Use the live tool schema to select filters and follow pagination. If a tool
omits a required field or cannot cover the requested period, verify it in the
report or export. Use the Missing Transactions report for its matching settings
and unmatched transfer list. Use the existing browser workflow for authorized
edits, imports, recalculations, and report generation.

The separate `submit_feedback` tool sends a message to CoinTracking's product
team. Use it only with the user's explicit approval for that message.

## Rate limits

CoinTracking support stated these limits for the MCP connector (December 2026):

- Keep tool calls to about 20 per minute. One tool call can count as several
  requests, because many tools fetch several pieces of data in the background.
- Do not send large parallel batches. Run tool calls one after another, or a
  few at a time.
- When a tool call fails, do not retry it at once in a loop. Wait a few
  seconds, and stop after a couple of attempts.
- Reconnecting or refreshing the sign-in has a separate limit of 60 attempts
  per minute.

Apply them as follows:

- Run one connector call at a time, and page sequentially. Plan for at most
  about 10 tool calls per minute, because one call can count several times.
- Never fan the connector out across subagents or parallel workers.
- Never retry `submit_feedback`. A retry can send the same message twice.
- On an `IP_BLOCKED` error, stop. Tell the user. The block applies to the
  user's IP address and can also lock the user out of the CoinTracking
  website. Do not retry, and do not use the website, another network or
  another source until the user confirms that the block has ended.
- For the full ledger, use an export from the website. Do not page through it
  with the connector.

These limits apply to the connector only and say nothing about the website.
Keep browser edits at a human pace.
