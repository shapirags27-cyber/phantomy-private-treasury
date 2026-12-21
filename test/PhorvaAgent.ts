import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { network } from 'hardhat';

const U = 1_000_000n; // 1 tUSD = 1e6 base units

// Ported from the PHANTOMY treasury tests, now per user, plus cumulative budget and revoke.
void describe('PhorvaVeil agent (bounded delegation)', async function () {
  const connection = await network.create();
  const { fhevm, viem } = connection;
  const [alice, agent, bob, mallory] = await viem.getWalletClients();

  type Veil = Awaited<ReturnType<typeof deploy>>;
  type Wallet = typeof alice;

  async function deploy() {
    return viem.deployContract('PhorvaVeil');
  }

  /** alice funds herself (1000 tUSD), appoints the agent and sets an encrypted policy. */
  async function setup(limit: bigint, budget: bigint, setPolicy = true) {
    const veil = await deploy();
    await veil.write.claimTestFunds({ account: alice.account });
    await veil.write.setAgent([agent.account.address], { account: alice.account });
    if (setPolicy) {
      const enc = await fhevm.client.encryptValues({
        values: [
          { type: 'euint64', value: limit },
          { type: 'euint64', value: budget },
        ],
        contractAddress: veil.address,
        userAddress: alice.account.address,
      });
      await veil.write.setAgentPolicy(
        [enc.encryptedValues[0] as `0x${string}`, enc.encryptedValues[1] as `0x${string}`, enc.inputProof],
        { account: alice.account },
      );
    }
    return veil;
  }

  async function pay(veil: Veil, amount: bigint, who: Wallet = agent) {
    const enc = await fhevm.helpers.encryptUint64({
      value: amount,
      contractAddress: veil.address,
      userAddress: who.account.address,
    });
    return veil.write.agentPay([alice.account.address, bob.account.address, enc.externalEuint64, enc.inputProof], {
      account: who.account,
    });
  }

  const dec = (veil: Veil, handle: `0x${string}`, who: Wallet) =>
    fhevm.helpers.decryptUint64({ euint64: handle, contractAddress: veil.address, userAddress: who.account.address });

  const balance = async (veil: Veil, user: Wallet) =>
    dec(veil, await veil.read.confidentialBalanceOf([user.account.address]), user);

  async function approvedOf(veil: Veil, id: bigint, who: Wallet) {
    return fhevm.helpers.decryptBool({
      ebool: await veil.read.agentWasApproved([id]),
      contractAddress: veil.address,
      userAddress: who.account.address,
    });
  }

  void it('pays an allowed amount and updates encrypted balances', async function () {
    const veil = await setup(300n * U, 1000n * U);
    await pay(veil, 200n * U);
    assert.equal(await balance(veil, bob), 200n * U);
    assert.equal(await balance(veil, alice), 800n * U);
    assert.equal(await approvedOf(veil, 1n, alice), true);
    assert.equal(await approvedOf(veil, 1n, agent), true); // the agent can read its own outcome
  });

  void it('pays zero when the amount exceeds the encrypted per-payment limit', async function () {
    const veil = await setup(300n * U, 1000n * U);
    await pay(veil, 301n * U);
    assert.equal(await balance(veil, bob), 0n);
    assert.equal(await balance(veil, alice), 1000n * U);
    assert.equal(await approvedOf(veil, 1n, alice), false);
  });

  void it('pays zero when the amount exceeds the principal balance', async function () {
    const veil = await setup(5_000n * U, 5_000n * U);
    await pay(veil, 2_000n * U); // alice only has 1000
    assert.equal(await balance(veil, bob), 0n);
    assert.equal(await balance(veil, alice), 1000n * U);
  });

  void it('enforces the cumulative budget (the gap PHANTOMY listed as known)', async function () {
    const veil = await setup(300n * U, 300n * U); // each payment <= 300, total <= 300
    await pay(veil, 200n * U); // ok, budget left 100
    await pay(veil, 200n * U); // each is within the limit, but exceeds the remaining budget -> 0
    assert.equal(await balance(veil, bob), 200n * U);
    assert.equal(await balance(veil, alice), 800n * U);
    assert.equal(await approvedOf(veil, 2n, alice), false);
    assert.equal(await dec(veil, await veil.read.agentBudgetOf([alice.account.address]), alice), 100n * U);
    await pay(veil, 100n * U); // exactly the remainder is allowed
    assert.equal(await balance(veil, bob), 300n * U);
    assert.equal(await dec(veil, await veil.read.agentBudgetOf([alice.account.address]), alice), 0n);
  });

  void it('is default-deny: an agent with no policy can pay nothing', async function () {
    const veil = await setup(0n, 0n, false);
    await pay(veil, 1n * U);
    assert.equal(await balance(veil, bob), 0n);
    assert.equal(await balance(veil, alice), 1000n * U);
  });

  void it("rejects payment requests from anyone except the principal's agent", async function () {
    const veil = await setup(300n * U, 1000n * U);
    await assert.rejects(pay(veil, 10n * U, mallory), /Not agent/);
    await assert.rejects(pay(veil, 10n * U, alice), /Not agent/); // even the principal must use manual transfers
  });

  void it('lets the principal revoke the agent, which also resets the policy', async function () {
    const veil = await setup(300n * U, 1000n * U);
    await veil.write.revokeAgent({ account: alice.account });
    await assert.rejects(pay(veil, 10n * U), /Not agent/);
    // A new agent starts from default-deny, not from the old policy.
    await veil.write.setAgent([agent.account.address], { account: alice.account });
    await pay(veil, 10n * U);
    assert.equal(await balance(veil, bob), 0n);
  });

  void it('keeps policy and balances private from the agent and strangers', async function () {
    const veil = await setup(300n * U, 1000n * U);
    const limit = await veil.read.agentLimitOf([alice.account.address]);
    assert.equal(await dec(veil, limit, alice), 300n * U);
    await assert.rejects(dec(veil, limit, agent));
    await assert.rejects(dec(veil, limit, mallory));
    await assert.rejects(dec(veil, await veil.read.confidentialBalanceOf([alice.account.address]), agent));
  });

  void it("does not let one user's agent spend another user's funds", async function () {
    const veil = await setup(300n * U, 1000n * U);
    await veil.write.claimTestFunds({ account: bob.account });
    const enc = await fhevm.helpers.encryptUint64({
      value: 10n * U,
      contractAddress: veil.address,
      userAddress: agent.account.address,
    });
    // agent is alice's agent only; bob never appointed it
    await assert.rejects(
      veil.write.agentPay([bob.account.address, mallory.account.address, enc.externalEuint64, enc.inputProof], {
        account: agent.account,
      }),
      /Not agent/,
    );
  });
});
