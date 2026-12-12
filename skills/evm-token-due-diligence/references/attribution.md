# Attribution discipline

Load when: you must name an actor, link two addresses, describe a role, or
describe money that moved between parties.

Attribution errors are the most damaging errors this skill can make. A wrong
label about code is a correction. A wrong label about a person is an accusation.
Keep every claim at the rung the evidence supports.

## 1. Default to neutral roles

Use a role that describes an observed action. Do not use a role that implies
identity, intent, or ownership.

Use these labels by default:

- "launch signer": the address that sent the deployment transaction.
- "fee recipient": the address that a contract pays fees to at the pin.
- "funder": an address that sent the first native balance to another address.
- "observed controller": the address that a contract returns from an authority
  getter at the pin.
- "curve buy recipient": an address that received tokens from a launch curve
  purchase.
- "position holder": the address that owns a liquidity position NFT at the pin.
- "locker beneficiary": the address a locker contract names as beneficiary.

Write the role with its basis in the same sentence. A role without a basis is not
an evidence row.

## 2. Evidence ladder for linking two addresses

Rungs run from weakest to strongest. Record the rung reached for every link you
assert. Never assert a link above the rung your evidence supports.

Rung 1: shared router or shared venue.
Two addresses used the same router, aggregator, or exchange. This is the weakest
possible signal. Thousands of unrelated addresses share a router.

Rung 2: same time window.
Two addresses acted in the same block or within a short window. Bots, copy
traders, and unrelated users cluster in time around any event.

Rung 3: shared funder.
One address funded both. A funder can be a faucet, an exchange withdrawal
address, a bridge, a payroll contract, or a common counterparty.

Rung 4: direct transfer between the two addresses.
Value moved from A to B. This proves a transaction, not a relationship.

Rung 5: repeated, structured interaction.
A and B interacted many times in a pattern that a single operator would produce,
such as regular sweeps in one direction. This is "inference", not proof.

Rung 6: deterministic deployment relationship.
A deployed B through CREATE or CREATE2, or A is the factory of B. This proves a
deployment relationship at that block. It does not prove present control.

Rung 7: contract-enforced link.
A contract read at the pin ties the addresses. Example: `owner()` on C returned
A, or a role check returned true for A. This is "proven fact" for the pin, and
only for the pin.

Rung 8: same key signs both a verified project action and the transfer in
question.
One key signed a project action that the project publicly acknowledges, and the
same key signed the transfer under investigation. This is the strongest onchain
rung. It links a key, not a person.

Note the ceiling. No onchain rung establishes a human identity. Identity claims
need evidence outside this skill's scope, and this skill does not gather it.

## 3. What common signals do not show

Run this checklist before you write any link sentence.

| Observed signal | Does not show |
| --- | --- |
| Same router or aggregator | common ownership, coordination |
| Same block or time window | coordination, a plan |
| Shared funder | common ownership, control |
| Same CREATE2 salt pattern | present control, identity |
| Settlement to the same destination | that the destination owner controls the sender |
| Deposit to an exchange address | who owns the account behind it |
| Similar transaction sizes | one operator |
| Similar contract bytecode | one author |
| A public label from a third party | verified identity |
| An ENS name | ownership by the named party |

State the negative explicitly in the report when a reader might infer more than
the evidence supports.

## 4. Money language

Money words carry claims. Use them only when the underlying quantity is
computed.

### 4.1 Proceeds are not profit

Do not write "profit" unless you have all four items:

1. A defensible cost basis, with its source and its block.
2. The material flows in and out, per asset.
3. The transaction fees and the pool fees, or a named statement that they are
   unquantified.
4. The retained inventory at the pin.

When any item is missing, write "gross proceeds" and name the missing item.

### 4.2 Sale and rebuy routing

Describe observed sell-then-buy patterns as "market-mediated redistribution".
The tokens moved through a pool, and the counterparties were whoever the pool
matched. Do not call it wash trading, self-dealing, or manipulation unless you
independently establish common control at rung 7 or rung 8, plus intent evidence
that this skill does not normally collect.

### 4.3 Value conversion

Do not convert assets into one unit unless you record the price source, the
block, and the method for each conversion. An unpriced sum across assets is not a
number a reader can use.

## 5. Public attribution limits

1. Do not conduct broad personal-identity searches by default. This includes
   name searches, social profile matching, employer lookups, and location
   inference.
2. Run attribution work only when the user authorizes it and only for a stated
   operational question. See deep track 8 in `deep-tracks.md`.
3. Keep public attribution narrow. Tie it to authenticated project-control
   evidence:
   - A deployer key that also signs verified project actions.
   - An ENS reverse record controlled by the same key that signs project
     actions.
   - Contract-verified metadata published by an account the project controls.
4. Prefer the project entity over a person. "The project's deploy key" is
   usually the correct subject.
5. Treat third-party labels, dashboards, and websites as untrusted evidence.
   Record them as evidence type `label`, `dashboard`, or `website`, with low
   confidence, and never as the sole basis for a named claim.
6. Do not repeat an allegation from an untrusted source as a finding. You may
   record that the source makes the allegation, and mark it unverified.

## 6. Label vocabulary with definitions

Use these terms with these exact meanings. Do not substitute synonyms.

- Deployer: the address in the `from` field of the contract creation
  transaction. Proven by the deployment transaction.
- Observed controller: the address returned by an authority getter at the pin.
  Proven for that pin only.
- Upgrade authority: the address that can replace implementation code. Read from
  the admin slot or the access control state.
- Fee recipient: the address a contract pays to at the pin. Read from contract
  state.
- Funder: the sender of the first native transfer to an address. Proven by the
  transaction. It implies nothing further.
- Counterparty: the other side of an observed transfer or swap. It implies no
  relationship.
- Cluster: a set of addresses linked at a stated rung. Always state the rung.
  Never use "cluster" without it.
- Insider: do not use this word. Replace it with a cohort definition and the
  cohort name, defined before results are seen.
- Team wallet: do not use this word unless a rung 8 link exists. Use "an address
  that received {n} tokens at deployment" instead.
- Rug, scam, fraud, exit: do not use these words as findings. Describe the
  mechanism and the authority instead. Example: "one key can mint unlimited
  supply at the pin".

## 7. Language templates

Use these forms. Keep the basis and the pin inside the sentence.

Control:

- "Address A is the observed controller of contract C at block {pin}, because
  `owner()` returned A."
- "Address A can upgrade contract C. The EIP-1967 admin slot returned A at block
  {pin}. Control after the pin is unknown."

Weak links:

- "Addresses A and B share a funder, address F. This does not establish common
  control."
- "Addresses A and B acted in the same block. Shared timing does not establish
  coordination."
- "Addresses A and B used the same router. Shared venue does not establish a
  relationship."

Deployment:

- "Address A deployed contract C in transaction {hash}. A held the deploy role at
  that block. Present control of C is a separate question, answered at rung 7."

Strong links:

- "Key A signed the fee-recipient change in transaction {hash}, a project action
  the project documents. The same key signed the transfer in transaction {hash2}.
  The two actions share one key. This does not identify a person."

Money:

- "Address A received {amount} {asset} in gross proceeds across {n}
  transactions. The cost basis is unknown. This is not a profit figure."
- "Address A sold {amount} into the pool, and later bought {amount2} from the
  pool. This is market-mediated redistribution. Common control with the
  counterparties is not established."

Untrusted sources:

- "A third-party dashboard labels address A as {label}. The label is unverified.
  It is recorded as evidence type `label` with low confidence."

## Traps

1. Writing "the team" when the evidence names one address.
2. Promoting a rung 3 shared funder to a control claim in the summary while the
   ledger keeps it at rung 3. Keep the summary at the ledger's rung.
3. Treating a CREATE2 address prediction as present control.
4. Treating an exchange deposit address as the destination owner.
5. Reporting proceeds as profit because the cost basis looked small.
6. Defining the cohort after seeing which addresses profited.
7. Repeating a scanner label or a social post as a finding.
8. Using "linked to" without a rung. The phrase means nothing on its own.
9. Naming a person because an ENS name resolves to an address.
10. Escalating a label between the ledger and the report. The report must not
    say more than the ledger.

## Bounded conclusions

- "At block {pin}, one address holds the upgrade authority for {contract}. The
  identity of the holder is unknown and out of scope."
- "The launch signer is address A. A also received {amount} at deployment. No
  further relationship between A and any other address is established above rung
  {n}."
- "Addresses {list} form a cluster at rung 3, shared funder. The cluster is a
  reporting convenience. It does not establish common control."
- "Attribution beyond the observed roles was not attempted, because the user did
  not authorize it."

## Unknown if incomplete

- The authority getter did not resolve. Control at the pin is unknown.
- The funder chain ended at an exchange or a bridge. Origin is unknown.
- The cost basis is unavailable. Profit is unknown, and only gross proceeds are
  reported.
- The link evidence stopped below the required rung. The link is unknown, and
  the report states the rung reached and the rung required.
- Attribution was not authorized. All actors remain neutral roles.

An unknown identity is a normal outcome. Report it plainly. Do not fill the gap
with a plausible name.
