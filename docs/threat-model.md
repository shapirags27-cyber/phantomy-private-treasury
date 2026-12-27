# Phorva Veil: Threat Model

## Assets
- Encrypted balances, agent limits and budgets, multi-send amounts, market positions and pools
- User wallet keys, agent keys, the contract owner key, the market resolver key

## Threats and mitigations

| Threat | Mitigation | Status |
| --- | --- | --- |
| Someone other than a user's appointed agent spends that user's funds | `agentPay` requires `msg.sender == agentOf[principal]`; the principal cannot be bypassed by another user's agent | Tested |
| Agent pays more than the per-payment limit | Encrypted comparison; pays 0 | Tested |
| Agent drains the balance with many small payments (the old PHANTOMY gap) | Encrypted cumulative budget, decremented on every payment | Tested |
| Agent with no policy spends anything | Default-deny: limit and budget start at 0 | Tested |
| Compromised agent keeps spending | `revokeAgent` removes the agent and zeroes the policy in one transaction | Tested |
| Amount overflow in encrypted integers | Every amount clamped to 1,000,000 tUSD; per-user market stake cap; payout multiplier capped at 1000x, so uint64 never overflows | Tested (cap), reasoned (arithmetic) |
| Multi-send partially pays then fails | One balance check on the batch total; all recipients get 0 if it is not covered | Tested |
| Failed operations reveal why they failed | Encrypted failures pay 0 and never revert | By design |
| Amounts leak through events | Events contain no amounts, limits or outcomes | By design |
| Reading another user's balance, stake or policy | Per-address ACL on every ciphertext | Tested |
| Forged pool totals at market finalization | `FHE.checkSignatures` verifies KMS signatures against the exact handles | Tested |
| Non-creator spams markets | `createMarket` limited to owner-approved creators | Tested |
| Winning side is empty and funds get stranded | Market is voided and everyone is refunded | Tested |

## Known gaps (not yet handled)

- **Trusted resolver.** One resolver account posts market outcomes. There is no oracle, dispute process or timeout. A malicious or offline resolver can resolve wrongly or never. The resolution rule is published per market, but not enforced on-chain.
- **Trusted market creators and owner.** The owner sets the resolver and creators. A compromised owner key controls market administration (not user balances).
- **Faucet-minted tUSD.** The ledger is encrypted accounting, not a token. Real value needs a confidential token (e.g. ERC-7984) and custody design.
- **Agent can pay itself.** The agent may name itself as recipient. Limits bound the loss, but users should set small limits and budgets and use a dedicated agent key.
- **Metadata.** Recipient addresses, timing, request counts and market participation are public.
- **Pool reveal after close** is a deliberate trade-off (see privacy model).
- **Compromised user key** means full control of that user's balance.
- **Mock vs live.** Tests run in Zama's local mock. Live-network behaviour is proven only by the testnet flow scripts.
- **Not audited.**

## Out of scope
- Whether an AI agent decides correctly
- Prompt injection against an agent
- Compromise of Zama protocol infrastructure
- Licensing for real-money prediction markets


## Production beta (v2) resolution and market creation

- **Anyone can create a market** by locking a 0.005 tBNB bond. The bond returns when the market resolves or is voided without fault; the owner can slash it for spam or unresolvable markets. Question and rule text are length-limited.
- **Trading closes before measurement.** `resolveAfter` must be at least 10 minutes after `closeTime`, and the UI closes trading at a quarter of the horizon, so nobody trades after the answer is visible.
- **Automated resolver (keeper).** Machine-resolvable markets carry `asset`, `targetPrice` and `yesIfBelow` on-chain. The keeper reads the live price from CoinGecko, cross-checks Coinbase (skips if they differ by more than 1% or the sample is stale), and proposes the result with its evidence. The rule is deterministic: there is no free-form AI judgment on money outcomes.
- **Dispute window.** Anyone can dispute a proposal by locking a bond. The owner arbitrates: a correct disputer gets the bond back, a wrong one forfeits it.
- **Safety net.** If nothing settles 7 days after measurement, anyone can void the market and all stakes are refunded.
- **Remaining trust.** The keeper and the owner. The keeper key holds gas only. No decentralized oracle, no audit, tUSD has no value, and there is no real-money trading.

## Curator coverage and price sources

Non-crypto markets (indices, gold, oil, the dollar index, yields, VIX, large tech stocks) are priced from a single source, Yahoo Finance, with no second-source cross-check. A wrong or manipulated Yahoo value could therefore produce a wrong proposal. The proposal always carries its evidence, there is a dispute window, the owner can arbitrate, and anyone can void a stale market after 7 days, but this is a stated trust assumption (together with the keeper and the owner). Crypto prices keep the two-source check (CoinGecko vs Coinbase within 1%). The curator's headline-to-market mapping is plain rules over public RSS feeds; it cannot decide outcomes, only propose questions.

## Price board and creator baselines
- The board on the `data` branch is written only by the keeper's workflow token and is a convenience for the site; a stale or wrong board cannot settle a market by itself.
- Browser-created RELATIVE and MOVE markets carry a creator-supplied baseline. The keeper compares it with the price at the estimated creation time and refuses to propose a result if it is off by more than 2.5% (crypto) or 3% (other assets). Such a market is refunded through `voidStale` after 7 days. Threshold markets need no baseline.
- Non-crypto prices still come from one source (Yahoo Finance); creation time is estimated from the market's close and resolve times.

**News page.** `news.json` is third-party RSS content. The keeper strips HTML, limits lengths, accepts only http(s) links and drops old or future-dated items; the site renders it as plain text and outbound links only. News headlines are never used to decide any market outcome (resolution uses prices only).

## Data-settled event markets (v14)

The keeper settles four more kinds of market from public numbers instead of prices: Fed decisions (FRED `DFEDTARU`, upper limit of the target range the day after the decision), US CPI 12-month change (`CPIAUCNS`, not seasonally adjusted, one decimal), US unemployment (`UNRATE`) and earthquake counts (USGS catalog). Each is a threshold market whose `asset` string names the series. Trust assumptions: the keeper computes the number and anyone can dispute it in the window; FRED and USGS are single sources with no cross-check; the FOMC date table is hard-coded and tentative until the Fed confirms each meeting. If a number is not published within 7 days the market is voided and refunded.

## Football match markets (v17)

The keeper settles match markets (result, goals, both teams score, shots, shots on target, red card, first-half substitution, anytime scorer) from ESPN's public match data. Trust assumptions: ESPN is a single unaudited source; the keeper computes the number and anyone can dispute it. The keeper refuses to settle (and retries) when the match is not final, when it went to extra time or penalties, or when the data is incomplete (for example goal events that do not add up to the score), so missing data leads to a refund after 7 days rather than a wrong answer. Transfer-news markets are not offered because no public data source settles them.
