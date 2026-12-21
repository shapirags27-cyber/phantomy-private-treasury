# 3-minute demo script (Zama track)

1. **Problem (15s).** Public chains expose balances, amounts and bets. Phorva Veil keeps amounts and positions encrypted.
2. **Confidential balance (25s).** Claim test funds. Show the on-chain balance is a ciphertext handle; decrypt it in the UI as the owner.
3. **Bounded agent (40s).** Set an encrypted limit of 300 per payment and 500 total. The agent pays 200 (approved) and tries 400 (rejected). Nothing reveals the limit or why.
4. **Confidential multi-send (35s).** Tell the AI agent: "Send 50, 150 and 75 tUSD to these three addresses." Agent shows the plan and total; user approves; one tx. Show the explorer: addresses visible, amounts not.
5. **News-impact market (50s).** Paste a headline. The agent proposes markets with exact resolution rules; the user approves one and it is created on-chain. Two wallets place opposite positions. Show the explorer: no side, no amount.
6. **Reveal and settle (20s).** Close, publicly decrypt pool totals, finalize, resolve, claim. Winner's encrypted balance increases; loser's does not.
7. **Honesty slide (10s).** What is encrypted, who decrypts, what is still public, trusted resolver in this version.
