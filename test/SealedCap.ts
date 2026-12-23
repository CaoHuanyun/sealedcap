import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { network } from 'hardhat';

void describe('SealedCap total-public individual-sealed', async function () {
  const connection = await network.create();
  const { fhevm, viem } = connection;
  const [issuer, a, b, c] = await viem.getWalletClients();
  const publicClient = await viem.getPublicClient();

  void it('full flow: tier, reveal total, mulDiv allocate, ACL decrypt own', async function () {
    const now = Number((await publicClient.getBlock()).timestamp);
    // cap 100, full>=10, half>=5, deadline +60s, minBidders 3
    const sale = await viem.deployContract('SealedCap', [100n, 10n, 5n, BigInt(now + 60), 3n, 0n]);
    const bids: Array<[any, bigint, bigint]> = [
      [a, 12n, 80n], // full -> raw 80
      [b, 7n, 80n],  // half -> raw 40
      [c, 3n, 50n],  // zero -> raw 0 ; totalRaw=120 > cap100
    ];
    for (const [w, price, desired] of bids) {
      const ep = await fhevm.helpers.encryptUint64({ value: price, contractAddress: sale.address, userAddress: w.account.address });
      const ed = await fhevm.helpers.encryptUint64({ value: desired, contractAddress: sale.address, userAddress: w.account.address });
      await sale.write.submitBid([ep.externalEuint64, ep.inputProof, ed.externalEuint64, ed.inputProof], { account: w.account });
    }
    assert.equal(await sale.read.bidderCount(), 3n);
    // advance time past deadline
    await connection.provider.request({ method: 'evm_increaseTime', params: [120] });
    await connection.provider.request({ method: 'evm_mine', params: [] });
    await sale.write.closeBidding();
    await sale.write.revealTotal();
    const totalHandle = await sale.read.totalRaw();
    const { clearValue, checkSignaturesArgs } = await fhevm.helpers.decryptPublicUint64WithSignatures({ euint64: totalHandle });
    assert.equal(clearValue, 120n);
    await sale.write.allocate([clearValue, checkSignaturesArgs.decryptionProof]);
    // allocations: 80*100/120=66, 40*100/120=33, 0
    const expected = [66n, 33n, 0n];
    for (let i = 0; i < 3; i++) {
      const w = bids[i][0];
      const clear = await fhevm.helpers.decryptUint64({
        euint64: await sale.read.allocationOf([w.account.address]),
        contractAddress: sale.address, userAddress: w.account.address,
      });
      assert.equal(clear, expected[i]);
    }
    const agg = await fhevm.helpers.decryptUint64({
      euint64: await sale.read.aggregate(), contractAddress: sale.address, userAddress: issuer.account.address,
    });
    assert.equal(agg, 99n);
  });

  void it('below minBidders cancels with no reveal', async function () {
    const now = Number((await publicClient.getBlock()).timestamp);
    const sale = await viem.deployContract('SealedCap', [100n, 10n, 5n, BigInt(now + 60), 3n, 0n]);
    const ep = await fhevm.helpers.encryptUint64({ value: 12n, contractAddress: sale.address, userAddress: a.account.address });
    const ed = await fhevm.helpers.encryptUint64({ value: 80n, contractAddress: sale.address, userAddress: a.account.address });
    await sale.write.submitBid([ep.externalEuint64, ep.inputProof, ed.externalEuint64, ed.inputProof], { account: a.account });
    await connection.provider.request({ method: 'evm_increaseTime', params: [120] });
    await connection.provider.request({ method: 'evm_mine', params: [] });
    await sale.write.closeBidding();
    await sale.write.revealTotal();
    assert.equal(await sale.read.phase(), 3); // Cancelled
    assert.equal(await sale.read.totalRevealed(), false);
  });
});
