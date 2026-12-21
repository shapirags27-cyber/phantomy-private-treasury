# Phorva Veil: Privacy Model

Phorva Veil keeps **amounts, limits, positions and outcomes** encrypted with Zama FHE. It does **not** hide
who transacts with whom. This is confidential finance, not anonymity.

## Encrypted (Zama FHE)

| Data | Who can decrypt |
| --- | --- |
| Account balance (tUSD ledger) | The account owner |
| Transfer and multi-send amounts, batch total | Recipients see only their own balance. The sender sees the batch success flag |
| Agent per-payment limit and remaining budget | The principal (the user who set them) |
| Agent payment amounts and approval outcome | Principal and agent can read the outcome flag; amounts only show up in balances |
| A market position: **side (YES/NO) and amount** | Only that user |
| Market pool totals | Encrypted while trading is open. After `closeMarket`, both totals are **publicly decryptable** and `finalizeMarket` verifies the KMS signatures on-chain |
| Winnings | Computed on encrypted stakes, credited to the encrypted balance, readable only by the claimer |

## Public

- Addresses of users, recipients, agents, market creators and the resolver
- That a transfer, multi-send batch, agent payment, forecast or position happened, and when (events carry ids and addresses, never amounts)
- Batch size of a multi-send
- Market text: question, resolution rule, news source, timings, status
- Free-forecast YES/NO choices, counts, and forecasting reputation
- After close: the two pool totals and the payout ratio
- Transaction metadata: sender, gas, timing

## Design choices that protect privacy

- **Encrypted failures never revert.** Insufficient balance, a breached limit or an exceeded stake cap moves 0 instead of reverting, because a revert would reveal the result of an encrypted comparison.
- **Events carry no amounts, limits or outcomes.**
- **Per-address decryption permissions (ACL).** Every ciphertext is readable only by the addresses explicitly allowed.

## What this does NOT protect

- Wallet addresses, counterparties and timing are public. Positions are hidden, but *that a user took a position* is not.
- Claiming reveals that an address participated in a market.
- The agent and the user see plaintext amounts before encrypting them.
- Pool totals become public after close. That is needed to fix a payout ratio, because FHE cannot divide by an encrypted number.
- A compromised agent key can spend up to the user's encrypted limits until the user revokes.
- FHE does not make an agent's decisions correct or safe.
- tUSD is a testnet demo unit. Nothing here moves real value.
