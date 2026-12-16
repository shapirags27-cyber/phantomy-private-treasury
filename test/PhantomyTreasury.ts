import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { network } from 'hardhat';

void describe('PhantomyTreasury', async function () {
  const connection = await network.create();
  const { fhevm, viem } = connection;
  const [owner, agent, bob, mallory] = await viem.getWalletClients();

  async function setup(balance: bigint, limit: bigint) {
    const t = await viem.deployContract('PhantomyTreasury', [agent.account.address]);
    const dep = await fhevm.helpers.encryptUint64({
      value: balance, contractAddress: t.address, userAddress: owner.account.address });
    await t.write.deposit([dep.externalEuint64, dep.inputProof], { account: owner.account });
    const lim = await fhevm.helpers.encryptUint64({
      value: limit, contractAddress: t.address, userAddress: owner.account.address });
    await t.write.setPaymentLimit([lim.externalEuint64, lim.inputProof], { account: owner.account });
    return t;
  }

  async function pay(t: any, amount: bigint, who = agent) {
    const enc = await fhevm.helpers.encryptUint64({
      value: amount, contractAddress: t.address, userAddress: who.account.address });
    return t.write.requestPayment(
      [bob.account.address, enc.externalEuint64, enc.inputProof], { account: who.account });
  }

  const dec = (t: any, handle: any, who: any) =>
    fhevm.helpers.decryptUint64({ euint64: handle, contractAddress: t.address, userAddress: who.account.address });

  void it('pays an allowed amount and updates encrypted balances', async function () {
    const t = await setup(1000n, 300n);
    await pay(t, 200n);
    assert.equal(await dec(t, await t.read.balanceOf([bob.account.address]), bob), 200n);
    assert.equal(await dec(t, await t.read.treasuryBalance(), owner), 800n);
  });

  void it('pays zero when the amount exceeds the encrypted limit', async function () {
    const t = await setup(1000n, 300n);
    await pay(t, 301n);
    assert.equal(await dec(t, await t.read.balanceOf([bob.account.address]), bob), 0n);
    assert.equal(await dec(t, await t.read.treasuryBalance(), owner), 1000n);
  });

  void it('pays zero when the amount exceeds the treasury balance', async function () {
    const t = await setup(100n, 500n);
    await pay(t, 200n);
    assert.equal(await dec(t, await t.read.balanceOf([bob.account.address]), bob), 0n);
    assert.equal(await dec(t, await t.read.treasuryBalance(), owner), 100n);
  });

  void it('rejects payment requests from anyone except the agent', async function () {
    const t = await setup(1000n, 300n);
    await assert.rejects(pay(t, 10n, mallory));
  });

  void it('rejects deposits and limit changes from non-owners', async function () {
    const t = await setup(1000n, 300n);
    const enc = await fhevm.helpers.encryptUint64({
      value: 1n, contractAddress: t.address, userAddress: mallory.account.address });
    await assert.rejects(
      t.write.deposit([enc.externalEuint64, enc.inputProof], { account: mallory.account }));
    await assert.rejects(
      t.write.setPaymentLimit([enc.externalEuint64, enc.inputProof], { account: mallory.account }));
  });

  void it('lets the owner learn the approval outcome', async function () {
    const t = await setup(1000n, 300n);
    await pay(t, 100n);
    const ok = await fhevm.helpers.decryptBool({
      ebool: await t.read.wasApproved([1n]), contractAddress: t.address, userAddress: owner.account.address });
    assert.equal(ok, true);
  });
});