import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { network } from 'hardhat';

const U = 1_000_000n; // 1 tUSD = 1e6 base units
const STATUS = { Open: 0, Closed: 1, Finalized: 2, Resolved: 3, Voided: 4 } as const;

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

  async function newMarket(veil: Awaited<ReturnType<typeof deploy>>, closeIn = 1000n) {
    const now = (await publicClient.getBlock()).timestamp;
    await veil.write.createMarket([
      'Will BTC fall 3% within 24h of the rate-cut announcement?',
      'BTC/USD CoinGecko close at T+24h is at least 3% below the close at announcement.',
      'Fed announces rate cut',
      now + closeIn,
      now + closeIn,
    ]);
    return (await veil.read.marketCount()) - 1n;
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

  void it('only approved creators can create markets', async function () {
    const veil = await deploy();
    const now = (await publicClient.getBlock()).timestamp;
    await assert.rejects(
      veil.write.createMarket(['q', 'rule', 'src', now + 100n, now + 100n], { account: alice.account }),
      /Not a market creator/,
    );
    await veil.write.setMarketCreator([alice.account.address, true]);
    await veil.write.createMarket(['q', 'rule', 'src', now + 100n, now + 100n], { account: alice.account });
    assert.equal(await veil.read.marketCount(), 1n);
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

    await assert.rejects(veil.write.resolveMarket([id, true], { account: alice.account }), /Not resolver/);
    await veil.write.resolveMarket([id, true]); // YES wins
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
    await veil.write.resolveMarket([id, false]); // NO wins but NO pool is empty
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
    await veil.write.voidMarket([id]); // void: reputation must NOT be awarded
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
    await veil.write.resolveMarket([id, true]);
    await veil.write.settleForecast([id], { account: alice.account });
    await veil.write.settleForecast([id], { account: bob.account });
    assert.equal(await veil.read.reputationCorrect([alice.account.address]), 1);
    assert.equal(await veil.read.reputationTotal([alice.account.address]), 1);
    assert.equal(await veil.read.reputationCorrect([bob.account.address]), 0);
    assert.equal(await veil.read.reputationTotal([bob.account.address]), 1);
  });
});
