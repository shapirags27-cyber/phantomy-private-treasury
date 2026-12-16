# PHANTOMY Threat Model

## Assets
- Treasury balance, payment limit, payment amounts, recipient balances (encrypted)
- Owner and agent signing keys

## Threats and mitigations

| Threat | Mitigation | Status |
|---|---|---|
| Non-agent submits payments | onlyAgent check | Tested |
| Non-owner deposits or changes the limit | onlyOwner check | Tested |
| Agent requests more than the limit | Encrypted comparison, pays zero | Tested |
| Agent requests more than the balance | Encrypted comparison, pays zero | Tested |
| Amounts leak through events | Events contain no amounts or outcomes | By design |
| Someone reads another user's balance | Per-address decryption permissions (ACL) | By design |
| Failed requests reveal why they failed | Rejected requests pay zero instead of reverting | By design |

## Known gaps (not yet handled)
- The limit is per payment, not cumulative. A compromised agent can make many payments up to the full balance.
- Compromised agent key: can spend within the limit until the owner calls setAgent.
- Compromised owner key: full control of the treasury.
- Encrypted integers can overflow on deposit or credit. Range checks are needed before production.
- Recipient addresses, timing and request count are public metadata.
- The agent sees plaintext amounts before encrypting them.
- The ledger is accounting only. Real token custody comes with a confidential token.
- Tests run in Zama's local mock mode, not on a live network yet.

## Out of scope
- Whether the AI agent decides correctly
- Prompt injection against the agent
- Compromise of Zama protocol infrastructure
