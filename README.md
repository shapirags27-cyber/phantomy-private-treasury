# Phorva Veil

**Autonomy without blind trust.**

One confidential ledger for a wallet, multi-send, bounded AI-agent payments and news-impact prediction markets.
Amounts, limits and positions stay encrypted with the [Zama FHEVM](https://docs.zama.org/protocol). Built for the
BNB Chain Privacy Hackathon (Zama track). **Testnet only, unaudited.**

> Phorva Veil is the continuation of PHANTOMY Private Treasury. The PHANTOMY treasury idea (an agent that can pay
> only inside encrypted limits) is now the per-user agent module of Phorva Veil.

## Modules

| Module | Contract | What it does |
| --- | --- | --- |
| Wallet | `PhorvaLedger.sol` | Encrypted `tUSD` balances (testnet unit, no value), faucet, confidential transfer |
| Multi-send | `PhorvaMultiSend.sol` | One transaction pays up to 20 recipients a different **encrypted** amount, all-or-nothing |
| Agent | `PhorvaAgent.sol` | Appoint one agent with an **encrypted per-payment limit and cumulative budget**. Default-deny, revocable |
| Markets | `PhorvaMarkets.sol` | News-impact markets: free forecasting with reputation, plus confidential positions (**side and amount encrypted**) |
| Product | `PhorvaVeil.sol` | All modules in one contract sharing one encrypted ledger |

An AI agent can act two ways, and never holds a user's keys: it prepares payloads for the user to sign, or it acts
inside the encrypted limits the user set for it.

## Demo story

1. Claim test funds. The balance is a ciphertext only you can decrypt.
2. Appoint an agent with limits: 300 per payment, 500 total (encrypted).
3. The agent pays 200 (approved) and tries 400 (rejected, nothing revealed about why).
4. Send one multi-send to several people with different hidden amounts.
5. Create a news-impact market, take opposite hidden positions, reveal pool totals at close, resolve, claim.

## Docs
- [Privacy model](docs/privacy-model.md): what is encrypted, who can decrypt, what stays public
- [Threat model](docs/threat-model.md): threats, mitigations and known gaps
- [Demo script](docs/DEMO_SCRIPT.md)

## Run it

Requires Node.js 22.23.4 or later. Hardhat does not run natively on Android, so compile and test in GitHub Codespaces.

    npm install
    npm run compile
    npm test

## Deploy to BNB testnet (chain 97)

Use a **fresh wallet** funded with tBNB. Never reuse a key that has been exposed. In Codespaces:

    npm run compile
    npm run export:artifact     # writes deploy/PhorvaVeil.json (ABI + bytecode)

Then, from Termux (keys are read hidden and never saved):

    bash deploy/run-veil.sh     # deploys, writes deploy/bsc-testnet.veil.json
    bash deploy/flow-veil.sh    # end-to-end proof: agent payments, rejected payment, multi-send

## Trust assumptions
- One resolver account posts market outcomes (no oracle yet). Every market publishes its exact resolution rule.
- Market creators and the resolver are set by the contract owner.
- tUSD is faucet-minted accounting, not real money. There is no real-money trading here.
- Pool totals become public after a market closes, which fixes the payout ratio. Individual stakes stay encrypted.

## Status
- All modules compile with solc 0.8.27.
- The merged test suite (ledger, multi-send, agent, markets) has been written but **not yet run**. Run `npm test` and fix anything the FHEVM mock reports before deploying.
- Not yet built: the new web app (the existing `frontend/` is still the PHANTOMY treasury UI), the news-to-market generator, the AI agent service.
- Not building: P2P marketplace.

## History: PHANTOMY testnet proof (legacy contract)
- Contract: `0x5b789b8aad7dcbd496d34fc59c13e5b5592d71d9` on BNB Smart Chain testnet (chain 97)
- Flow: encrypted deposit, encrypted limit, approved payment, rejected over-limit payment
- Reproduce: `bash deploy/flow.sh` (treasury 800, recipient 200, request 1 approved, request 2 rejected)
- The legacy files `deploy/PhantomyTreasury.json`, `deploy/bsc-testnet.json`, `deploy/flow.*` and `frontend/` stay until the frontend moves to PhorvaVeil.

## License
BSD-3-Clause-Clear (see `LICENSE`). Contract source headers use MIT.


## Production beta (public testnet)

Open market creation with a refundable bond, trading that closes before the price is measured, an automated keeper (`keeper/keeper.mjs`, scheduled by `.github/workflows/keeper.yml`) that settles price markets from live data with evidence, a dispute window with owner arbitration, and a 7-day stale-market refund. See `docs/threat-model.md` for exactly what is trusted.

### Curator coverage

The keeper's AI curator (rule-based, not an LLM) publishes up to six markets a day across five categories: crypto, finance, tech, business and world. It reads public RSS news (CoinDesk, Cointelegraph, CNBC, MarketWatch, TechCrunch, The Verge, BBC, Al Jazeera), maps a headline to a price-verifiable market (a coin, the S&P 500, Nasdaq, gold, Brent oil, the dollar index, the 10-year yield, VIX, or a large tech stock; "will A outperform B", "will it move at least x%", "will it rise or fall x%"; 3-hour and 24-hour horizons), and picks the category with the fewest markets so far today. Stock, index and commodity markets are only opened while the exchange is open for the whole window; at nights and weekends it falls back to labelled crypto "market watch" markets. Crypto prices come from CoinGecko cross-checked with Coinbase. All other prices come from a single source, Yahoo Finance, and the keeper writes that source in the evidence of every result.

### Price board and baseline checks
The keeper publishes a live price board (crypto, indices, gold, oil, big tech stocks) to the `data` branch as `prices.json`, at most about 10 minutes stale. The site reads it for the baseline price of new markets, because browsers cannot call Yahoo. Before the keeper proposes a result for a market someone else created, it re-checks that market's baseline against the real price at creation time and skips it if the two differ by more than 2.5% (crypto) or 3% (everything else).

The same push also writes `news.json`: live headlines (crypto, finance, tech, business, world) from public RSS feeds, refreshed every 10 minutes, newest 20 per category. They are sanitized to plain text and the site shows them only as links to the original outlet.
