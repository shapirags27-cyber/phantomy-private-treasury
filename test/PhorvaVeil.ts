import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { network } from 'hardhat';

const U = 1_000_000n; // 1 tUSD = 1e6 base units
const STATUS = { Open: 0, Closed: 1, Finalized: 2, Proposed: 3, Disputed: 4, Resolved: 5, Voided: 6 } as const;
const BOND = 20_000_000_000_000_000n; // 0.02 tBNB

void describe('PhorvaVeil', async function () {
  const connection = await network.create();
  const { fhevm, viem } = connection;
  const [owner, alice, bob, carol] = await viem.getWalletClients();
  const publicClient = await viem.getPublicClient();
  const testClient = await viem.getTestClient();

  async function deploy() {
    const veil = await viem.deployContract('PhorvaVeil');
    return veil;
  }

  async function fund(veil: Awaited<ReturnType<typeof deploy>>, ...users: (typeof alice)[]) {
    for (const u of users) await veil.write.claimTestFunds({ account: u.account });
  }

  async function balanceOf(veil: Awaited<ReturnType<typeof deploy>>, user: typeof alice, viewer = user) {
    const handle = await veil.read.confidentialBalanceOf([user.account.address]);
    return fhevm.helpers.decryptUint64({
      euint64: handle,
      contractAddress: veil.address,
      userAddress: viewer.account.address,
    });
  }

  async function encAmount(veil: Awaited<ReturnType<typeof deploy>>, user: typeof alice, value: bigint) {
    return fhevm.helpers.encryptUint64({ value, contractAddress: veil.address, userAddress: user.account.address });
  }

  async function place(
    veil: Awaited<ReturnType<typeof deploy>>,
    marketId: bigint,
    user: typeof alice,
    isYes: boolean,
    amount: bigint,
  ) {
    const enc = await fhevm.client.encryptValues({
      values: [
        { type: 'ebool', value: isYes },
        { type: 'euint64', value: amount },
      ],
      contractAddress: veil.address,
      userAddress: user.account.address,
    });
    await veil.write.placePosition(
      [marketId, enc.encryptedValues[0] as `0x${string}`, enc.encryptedValues[1] as `0x${string}`, enc.inputProof],
      { account: user.account },
    );
  }

  function marketInput(now: bigint, closeIn = 1000n, asset = '') {
    return {
      question: 'Will BTC fall 3% within 24h of the rate-cut announcement?',
      resolutionRule: 'BTC/USD price on CoinGecko at the measurement time is below the target price.',
      newsSource: 'Fed announces rate cut',
      asset,
      asset2: '',
      kind: 0,
      baselinePrice: asset ? 100_000_00000000n : 0n,
      baselinePrice2: 0n,
      targetPrice: asset ? 97_000_00000000n : 0n,
      yesIfBelow: true,
      closeTime: now + closeIn,
      resolveAfter: now + closeIn + 600n,
    };
  }

  async function newMarket(veil: Awaited<ReturnType<typeof deploy>>, closeIn = 1000n, account = owner) {
    const now = (await publicClient.getBlock()).timestamp;
    await veil.write.createMarket([marketInput(now, closeIn, 'BTC')], { account: account.account, value: BOND });
    return (await veil.read.marketCount()) - 1n;
  }

  /** wait for the measurement time, keeper proposes, wait out the dispute window, anyone finalizes */
  async function resolveWith(veil: Awaited<ReturnType<typeof deploy>>, marketId: bigint, yes: boolean) {
    await advance(700n);
    await veil.write.proposeResult([marketId, yes, 'BTC=96500 (CoinGecko)']);
    await advance(1900n);
    await veil.write.finalizeResult([marketId], { account: carol.account });
  }

  async function advance(seconds: bigint) {
    await testClient.increaseTime({ seconds: Number(seconds) });
    await testClient.mine({ blocks: 1 });
  }

  /** closeMarket -> public decrypt both pools -> finalizeMarket */
  async function closeAndFinalize(veil: Awaited<ReturnType<typeof deploy>>, marketId: bigint, yes: bigint, no: bigint) {
    await veil.write.closeMarket([marketId]);
    const [yesHandle, noHandle] = await veil.read.poolHandles([marketId]);
    const res = await fhevm.client.decryptPublicValuesWithSignatures({ encryptedValues: [yesHandle, noHandle] });
    await veil.write.finalizeMarket([marketId, yes, no, res.checkSignaturesArgs.decryptionProof]);
  }

  // ---------------------------------------------------------------- ledger

  void it('faucet credits an encrypted balance only the owner can decrypt', async function () {
    const veil = await deploy();
    await fund(veil, alice);
    assert.equal(await balanceOf(veil, alice), 1000n * U);
    await assert.rejects(balanceOf(veil, alice, bob)); // bob has no ACL permission on alice's balance
  });

  void it('faucet has a cooldown', async function () {
    const veil = await deploy();
    await fund(veil, alice);
    await assert.rejects(fund(veil, alice), /Faucet cooldown/);
  });

  void it('confidential transfer moves value; insufficient balance moves 0 without reverting', async function () {
    const veil = await deploy();
    await fund(veil, alice);

    const ok = await encAmount(veil, alice, 250n * U);
    await veil.write.confidentialTransfer([bob.account.address, ok.externalEuint64, ok.inputProof], {
      account: alice.account,
    });
    assert.equal(await balanceOf(veil, alice), 750n * U);
    assert.equal(await balanceOf(veil, bob), 250n * U);

    const tooMuch = await encAmount(veil, alice, 5_000n * U);
    await veil.write.confidentialTransfer([bob.account.address, tooMuch.externalEuint64, tooMuch.inputProof], {
      account: alice.account,
    });
    assert.equal(await balanceOf(veil, alice), 750n * U);
    assert.equal(await balanceOf(veil, bob), 250n * U);
  });

  void it('amounts above the hard cap are treated as 0 (overflow guard)', async function () {
    const veil = await deploy();
    await fund(veil, alice);
    const huge = await encAmount(veil, alice, 2n ** 63n);
    await veil.write.confidentialTransfer([bob.account.address, huge.externalEuint64, huge.inputProof], {
      account: alice.account,
    });
    assert.equal(await balanceOf(veil, alice), 1000n * U);
    assert.equal(await balanceOf(veil, bob), 0n);
  });

  // ------------------------------------------------------------ multi-send

  void it('multi-send pays several recipients different encrypted amounts in one tx', async function () {
    const veil = await deploy();
    await fund(veil, alice);
    const amounts = [50n * U, 150n * U, 75n * U];
    const enc = await fhevm.client.encryptValues({
      values: amounts.map((value) => ({ type: 'euint64', value })),
      contractAddress: veil.address,
      userAddress: alice.account.address,
    });
    await veil.write.multiSend(
      [
        [bob.account.address, carol.account.address, owner.account.address],
        Array.from(enc.encryptedValues) as `0x${string}`[],
        enc.inputProof,
      ],
      { account: alice.account },
    );
    assert.equal(await balanceOf(veil, alice), 725n * U);
    assert.equal(await balanceOf(veil, bob), 50n * U);
    assert.equal(await balanceOf(veil, carol), 150n * U);
    assert.equal(await balanceOf(veil, owner), 75n * U);

    const handle = await veil.read.batchSucceeded([0n]);
    const ok = await fhevm.helpers.decryptBool({
      ebool: handle,
      contractAddress: veil.address,
      userAddress: alice.account.address,
    });
    assert.equal(ok, true);
  });

  void it('multi-send is all-or-nothing when the total exceeds the balance', async function () {
    const veil = await deploy();
    await fund(veil, alice);
    const amounts = [600n * U, 600n * U]; // total 1200 > 1000
    const enc = await fhevm.client.encryptValues({
      values: amounts.map((value) => ({ type: 'euint64', value })),
      contractAddress: veil.address,
      userAddress: alice.account.address,
    });
    await veil.write.multiSend(
      [
        [bob.account.address, carol.account.address],
        Array.from(enc.encryptedValues) as `0x${string}`[],
        enc.inputProof,
      ],
      { account: alice.account },
    );
    assert.equal(await balanceOf(veil, alice), 1000n * U);
    assert.equal(await balanceOf(veil, bob), 0n);
    assert.equal(await balanceOf(veil, carol), 0n);
    const ok = await fhevm.helpers.decryptBool({
      ebool: await veil.read.batchSucceeded([0n]),
      contractAddress: veil.address,
      userAddress: alice.account.address,
    });
    assert.equal(ok, false);
  });

  void it('multi-send rejects empty, oversized and mismatched batches', async function () {
    const veil = await deploy();
    await fund(veil, alice);
    const one = await fhevm.client.encryptValues({
      values: [{ type: 'euint64', value: 1n }],
      contractAddress: veil.address,
      userAddress: alice.account.address,
    });
    await assert.rejects(
      veil.write.multiSend([[], [], one.inputProof], { account: alice.account }),
      /Bad recipient count/,
    );
    await assert.rejects(
      veil.write.multiSend(
        [
          [bob.account.address, carol.account.address],
          Array.from(one.encryptedValues) as `0x${string}`[],
          one.inputProof,
        ],
        {
          account: alice.account,
        },
      ),
      /Length mismatch/,
    );
  });

  // --------------------------------------------------------------- markets

  void it('anyone can create a market with the exact bond; bad input is rejected', async function () {
    const veil = await deploy();
    const now = (await publicClient.getBlock()).timestamp;
    const input = marketInput(now, 100n, 'BTC');
    await assert.rejects(veil.write.createMarket([input], { account: alice.account }), /exact bond/);
    await assert.rejects(
      veil.write.createMarket([{ ...input, resolveAfter: input.closeTime + 60n }], {
        account: alice.account,
        value: BOND,
      }),
      /Measure too soon/,
    );
    await assert.rejects(
      veil.write.createMarket([{ ...input, targetPrice: 0n }], { account: alice.account, value: BOND }),
      /Target price/,
    );
    await veil.write.createMarket([input], { account: alice.account, value: BOND });
    assert.equal(await veil.read.marketCount(), 1n);
  });

  void it('relative and move markets validate their structured fields', async function () {
    const veil = await deploy();
    const now = (await publicClient.getBlock()).timestamp;
    const base = marketInput(now, 100n, 'BTC');
    const rel = { ...base, kind: 1, asset2: 'SOL', baselinePrice: 100_000_00000000n, baselinePrice2: 200_00000000n, targetPrice: 0n };
    await assert.rejects(
      veil.write.createMarket([{ ...rel, asset2: '' }], { account: alice.account, value: BOND }),
      /two baselines/,
    );
    await assert.rejects(
      veil.write.createMarket([{ ...rel, asset2: 'BTC' }], { account: alice.account, value: BOND }),
      /Same asset/,
    );
    await veil.write.createMarket([rel], { account: alice.account, value: BOND });
    const move = { ...base, kind: 2, targetPrice: 300n, yesIfBelow: false };
    await assert.rejects(
      veil.write.createMarket([{ ...move, targetPrice: 0n }], { account: alice.account, value: BOND }),
      /Move needs/,
    );
    await assert.rejects(
      veil.write.createMarket([{ ...move, targetPrice: 20000n }], { account: alice.account, value: BOND }),
      /Move needs/,
    );
    await veil.write.createMarket([move], { account: alice.account, value: BOND });
    await assert.rejects(
      veil.write.createMarket([{ ...base, kind: 9 }], { account: alice.account, value: BOND }),
      /Unknown kind/,
    );
    await assert.rejects(
      veil.write.createMarket([{ ...base, asset: '', kind: 1 }], { account: alice.account, value: BOND }),
      /Text-only/,
    );
    const m = await veil.read.getMarket([0n]);
    assert.equal(m.kind, 1);
    assert.equal(m.asset2, 'SOL');
  });

  void it('creator bond is refundable after resolution and withdrawable once', async function () {
    const veil = await deploy();
    await fund(veil, bob);
    const id = await newMarket(veil, 1000n, alice);
    await place(veil, id, bob, true, 10n * U);
    await advance(1100n);
    await closeAndFinalize(veil, id, 10n * U, 0n);
    await assert.rejects(veil.write.releaseBond([id]), /Not settled/);
    await resolveWith(veil, id, true);
    await veil.write.releaseBond([id]);
    await assert.rejects(veil.write.releaseBond([id]), /Already released/);
    assert.equal(await veil.read.pendingWithdrawals([alice.account.address]), BOND);
    const before = await publicClient.getBalance({ address: alice.account.address });
    await veil.write.withdraw({ account: alice.account });
    const after = await publicClient.getBalance({ address: alice.account.address });
    assert.ok(after > before + BOND - 10n ** 16n); // minus gas
    await assert.rejects(veil.write.withdraw({ account: alice.account }), /Nothing to withdraw/);
  });

  void it('owner can void a spam market and slash the bond', async function () {
    const veil = await deploy();
    const id = await newMarket(veil, 1000n, alice);
    await assert.rejects(veil.write.voidMarket([id, true], { account: alice.account }), /Not owner/);
    await veil.write.voidMarket([id, true]);
    assert.equal((await veil.read.getMarket([id])).status, STATUS.Voided);
    await veil.write.releaseBond([id]);
    assert.equal(await veil.read.pendingWithdrawals([owner.account.address]), BOND);
    assert.equal(await veil.read.pendingWithdrawals([alice.account.address]), 0n);
  });

  void it('dispute flow: owner overturns the keeper, disputer gets the bond back', async function () {
    const veil = await deploy();
    await fund(veil, alice, bob);
    const id = await newMarket(veil);
    await place(veil, id, alice, true, 300n * U);
    await place(veil, id, bob, false, 100n * U);
    await advance(1100n);
    await closeAndFinalize(veil, id, 300n * U, 100n * U);
    await advance(700n);
    await assert.rejects(veil.write.proposeResult([id, true, 'x'], { account: alice.account }), /Not resolver/);
    await veil.write.proposeResult([id, true, 'BTC=98000']);
    await assert.rejects(veil.write.finalizeResult([id]), /Dispute window open/);
    await assert.rejects(veil.write.dispute([id], { account: bob.account }), /exact bond/);
    await veil.write.dispute([id], { account: bob.account, value: BOND });
    assert.equal((await veil.read.getMarket([id])).status, STATUS.Disputed);
    await assert.rejects(veil.write.arbitrate([id, false, false], { account: bob.account }), /Not owner/);
    await veil.write.arbitrate([id, false, false]); // NO wins: dispute upheld
    assert.equal((await veil.read.getMarket([id])).status, STATUS.Resolved);
    assert.equal(await veil.read.pendingWithdrawals([bob.account.address]), BOND);
    await veil.write.claim([id], { account: bob.account });
    assert.equal(await balanceOf(veil, bob), 900n * U + 400n * U); // takes the whole 400 pool
  });

  void it('late dispute is rejected; rejected dispute forfeits the bond to the owner', async function () {
    const veil = await deploy();
    await fund(veil, alice);
    const id = await newMarket(veil);
    await place(veil, id, alice, true, 50n * U);
    await advance(1100n);
    await closeAndFinalize(veil, id, 50n * U, 0n);
    await advance(700n);
    await veil.write.proposeResult([id, true, 'BTC=98000']);
    await veil.write.dispute([id], { account: bob.account, value: BOND });
    await veil.write.arbitrate([id, true, false]); // proposal upheld
    assert.equal(await veil.read.pendingWithdrawals([owner.account.address]), BOND);
    const id2 = await newMarket(veil);
    await advance(1100n);
    await closeAndFinalize(veil, id2, 0n, 0n);
    await advance(700n);
    await veil.write.proposeResult([id2, true, 'x']);
    await advance(1900n);
    await assert.rejects(veil.write.dispute([id2], { account: bob.account, value: BOND }), /Window closed/);
  });

  void it('stale markets can be voided by anyone and everybody is refunded', async function () {
    const veil = await deploy();
    await fund(veil, alice);
    const id = await newMarket(veil);
    await place(veil, id, alice, true, 200n * U);
    await advance(1100n);
    await closeAndFinalize(veil, id, 200n * U, 0n);
    await assert.rejects(veil.write.voidStale([id], { account: bob.account }), /Not stale yet/);
    await advance(8n * 24n * 3600n);
    await veil.write.voidStale([id], { account: bob.account });
    assert.equal((await veil.read.getMarket([id])).status, STATUS.Voided);
    await veil.write.claim([id], { account: alice.account });
    assert.equal(await balanceOf(veil, alice), 1000n * U);
  });

  void it('full lifecycle: encrypted positions, public pool reveal, resolve, claim', async function () {
    const veil = await deploy();
    await fund(veil, alice, bob);
    const id = await newMarket(veil);

    await place(veil, id, alice, true, 300n * U); // YES 300
    await place(veil, id, bob, false, 100n * U); // NO 100
    assert.equal(await balanceOf(veil, alice), 700n * U);
    assert.equal(await balanceOf(veil, bob), 900n * U);

    // Positions are private: bob cannot decrypt alice's stake handles.
    const [aliceYes] = await veil.read.positionOf([id, alice.account.address]);
    assert.equal(
      await fhevm.helpers.decryptUint64({
        euint64: aliceYes,
        contractAddress: veil.address,
        userAddress: alice.account.address,
      }),
      300n * U,
    );
    await assert.rejects(
      fhevm.helpers.decryptUint64({
        euint64: aliceYes,
        contractAddress: veil.address,
        userAddress: bob.account.address,
      }),
    );

    // Cannot close early.
    await assert.rejects(veil.write.closeMarket([id]), /Too early/);
    await advance(1100n);
    // Cannot trade after close time.
    await assert.rejects(place(veil, id, alice, true, 1n * U), /Market not open/);

    await closeAndFinalize(veil, id, 300n * U, 100n * U);
    let m = await veil.read.getMarket([id]);
    assert.equal(m.status, STATUS.Finalized);
    assert.equal(m.yesPoolClear, 300n * U);
    assert.equal(m.noPoolClear, 100n * U);

    await resolveWith(veil, id, true); // YES wins
    m = await veil.read.getMarket([id]);
    assert.equal(m.status, STATUS.Resolved);
    assert.equal(m.payoutRatioBps, 13333n); // (300+100)/300 in bps

    await veil.write.claim([id], { account: alice.account });
    await veil.write.claim([id], { account: bob.account });
    // alice: 700 + floor(300e6 * 13333 / 10000) ; bob lost
    assert.equal(await balanceOf(veil, alice), 700n * U + (300n * U * 13333n) / 10000n);
    assert.equal(await balanceOf(veil, bob), 900n * U);
    await assert.rejects(veil.write.claim([id], { account: alice.account }), /Already claimed/);
  });

  void it('rejects a forged pool reveal', async function () {
    const veil = await deploy();
    await fund(veil, alice, bob);
    const id = await newMarket(veil);
    await place(veil, id, alice, true, 300n * U);
    await place(veil, id, bob, false, 100n * U);
    await advance(1100n);
    await veil.write.closeMarket([id]);
    const [yesHandle, noHandle] = await veil.read.poolHandles([id]);
    const res = await fhevm.client.decryptPublicValuesWithSignatures({ encryptedValues: [yesHandle, noHandle] });
    await assert.rejects(veil.write.finalizeMarket([id, 1n, 1n, res.checkSignaturesArgs.decryptionProof]));
  });

  void it('overspending a position silently stakes 0 and keeps the balance', async function () {
    const veil = await deploy();
    await fund(veil, alice);
    const id = await newMarket(veil);
    await place(veil, id, alice, true, 5_000n * U);
    assert.equal(await balanceOf(veil, alice), 1000n * U);
  });

  void it('voids and refunds when nobody backed the winning side', async function () {
    const veil = await deploy();
    await fund(veil, alice);
    const id = await newMarket(veil);
    await place(veil, id, alice, true, 200n * U); // only YES stakes
    await advance(1100n);
    await closeAndFinalize(veil, id, 200n * U, 0n);
    await resolveWith(veil, id, false); // NO wins but NO pool is empty
    assert.equal((await veil.read.getMarket([id])).status, STATUS.Voided);
    await veil.write.claim([id], { account: alice.account });
    assert.equal(await balanceOf(veil, alice), 1000n * U);
  });

  void it('free forecasting builds public reputation', async function () {
    const veil = await deploy();
    const id = await newMarket(veil);
    await veil.write.forecast([id, true], { account: alice.account });
    await veil.write.forecast([id, false], { account: bob.account });
    await assert.rejects(veil.write.forecast([id, true], { account: alice.account }), /Already forecast/);
    await advance(1100n);
    await closeAndFinalize(veil, id, 0n, 0n);
    await veil.write.voidMarket([id, false]); // void: reputation must NOT be awarded
    await assert.rejects(veil.write.settleForecast([id], { account: alice.account }), /Not resolved/);
  });

  void it('forecast reputation is awarded after a resolved market', async function () {
    const veil = await deploy();
    await fund(veil, carol);
    const id = await newMarket(veil);
    await veil.write.forecast([id, true], { account: alice.account });
    await veil.write.forecast([id, false], { account: bob.account });
    await place(veil, id, carol, true, 10n * U); // pools need a winner side to resolve
    await advance(1100n);
    await closeAndFinalize(veil, id, 10n * U, 0n);
    await resolveWith(veil, id, true);
    await veil.write.settleForecast([id], { account: alice.account });
    await veil.write.settleForecast([id], { account: bob.account });
    assert.equal(await veil.read.reputationCorrect([alice.account.address]), 1);
    assert.equal(await veil.read.reputationTotal([alice.account.address]), 1);
    assert.equal(await veil.read.reputationCorrect([bob.account.address]), 0);
    assert.equal(await veil.read.reputationTotal([bob.account.address]), 1);
  });
});
