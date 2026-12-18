# PHANTOMY Private Treasury

**Autonomy without blind trust.**

A confidential treasury where an AI agent can make permitted payments while balances, limits and amounts stay encrypted, built with Zama FHEVM for the BNB Privacy Hackathon (Zama track).

## How it works
1. The owner deposits an encrypted amount and sets an encrypted per-payment limit.
2. The agent submits an encrypted payment request.
3. The contract checks the amount against the limit and balance without decrypting anything.
4. If either check fails, zero is paid. Nothing is revealed about why.
5. The owner can decrypt the balance and approval outcomes. Recipients see only their own balance.

## Status
- Contract and 6 treasury tests pass in Zama's local mock environment
- Not yet deployed to a live testnet
- Frontend: in progress
- The ledger is encrypted accounting, not yet real token transfers

## Run it
Requires Node.js 22.23.4 or later.

    npm install
    npm run compile
    npm test

## Docs
- [Privacy model](docs/privacy-model.md)
- [Threat model](docs/threat-model.md)

## Roadmap
- Deploy to BNB Smart Chain testnet
- Frontend with wallet connection
- Cumulative spending budget per period
- Confidential token integration (ERC-7984)

## License
BSD-3-Clause-Clear

## Testnet proof (BNB Smart Chain testnet, chain 97)
- Contract: `0x5b789b8aad7dcbd496d34fc59c13e5b5592d71d9`
- Flow: encrypted deposit, encrypted limit, approved payment, rejected over-limit payment
- Reproduce: `bash deploy/flow.sh` (decrypted results: treasury 800, recipient 200, request 1 approved, request 2 rejected)
- Decryption uses Zama's relayer, so only the owner can read balances and outcomes
