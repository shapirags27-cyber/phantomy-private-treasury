# PHANTOMY Privacy Model

## Encrypted (Zama FHE)
- Treasury balance
- Per-payment spending limit
- Payment amounts
- Recipient balances
- Approval outcome of each request

## Public
- Owner and agent addresses
- Recipient addresses
- That a payment was requested (event with request id and recipient only)
- Transaction metadata: sender, gas, timing

## Who can decrypt
- Owner: treasury balance, limit, approval outcomes
- Agent: approval outcome of its own requests
- Recipient: only their own balance

## What this does NOT protect
- Recipient addresses and payment timing are public
- The agent sees plaintext amounts before encrypting them
- A compromised agent key can spend up to the limit
- This version is an encrypted accounting ledger, not real token transfers
- FHE does not make agent behavior safe or correct
