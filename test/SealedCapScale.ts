import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { network } from 'hardhat';

// Scale evidence for SealedCap (local FHE mock, measured — not extrapolated).
// 50 bidders, cap 100, tiers 10/5, desired 10 each, prices cycle 12/7/3
// => raw 10 (x17) / 5 (x17) / 0 (x16), totalRaw 255, allocations
// floor(10*100/255)=3, floor(5*100/255)=1, 0; aggregate 68.
// revealTotal/allocate are batched (BATCH_SIZE=10): each call must stay
// in a practical per-tx gas envelope; MAX_BIDDERS=200 hard guard.
void describe('SealedCap scale: 50-bidder batched reveal/allocate', async function () {
  const connection = await network.create();
  const { fhevm, viem } = connection;
  const [issuer] = await viem.getWalletClients();
  const publicClient = await viem.getPublicClient();

  async function nowTs(): Promise<number> {
    return Number((await publicClient.getBlock()).timestamp);
  }
  async function gasOf(hash: `0x${string}`): Promise<bigint> {
    const r = await publicClient.waitForTransactionReceipt({ hash });
    assert.equal(r.status, 'success');
    return r.gasUsed;
  }
  // Deterministic throwaway bidder addresses, impersonated + funded on the
  // local mock chain only (no real keys, no real funds).
  async function makeBidder(i: number): Promise<`0x${string}`> {
    const addr = ('0x' + (0x5ca1e000 + i).toString(16).padStart(40, '0')) as `0x${string}`;
    await connection.provider.request({ method: 'hardhat_impersonateAccount', params: [addr] });
    await connection.provider.request({
      method: 'hardhat_setBalance',
      params: [addr, '0x56BC75E2D63100000'], // 100 ETH mock
    });
    return addr;
  }
  async function bid(sale: any, addr: `0x${string}`, price: bigint, desired: bigint) {
    const ep = await fhevm.helpers.encryptUint64({ value: price, contractAddress: sale.address, userAddress: addr });
    const ed = await fhevm.helpers.encryptUint64({ value: desired, contractAddress: sale.address, userAddress: addr });
    return sale.write.submitBid([ep.externalEuint64, ep.inputProof, ed.externalEuint64, ed.inputProof],
      { account: addr });
  }

  void it('50 bidders: batched reveal/allocate gas measured, cursors advance', async function () {
    const sale = await viem.deployContract('SealedCap',
      [100n, 10n, 5n, BigInt((await nowTs()) + 3600), 3n, 0n]);
    assert.equal(await sale.read.MAX_BIDDERS(), 200n);
    assert.equal(await sale.read.BATCH_SIZE(), 10n);

    const prices = [12n, 7n, 3n];
    const addrs: Array<`0x${string}`> = [];
    let bidGasTotal = 0n;
    for (let i = 0; i < 50; i++) {
      const addr = await makeBidder(i);
      addrs.push(addr);
      bidGasTotal += await gasOf(await bid(sale, addr, prices[i % 3], 10n));
    }
    assert.equal(await sale.read.bidderCount(), 50n);
    console.log(`    [scale] 50 bids avg gasUsed=${bidGasTotal / 50n}`);

    await connection.provider.request({ method: 'evm_increaseTime', params: [3700] });
    await connection.provider.request({ method: 'evm_mine', params: [] });
    await sale.write.closeBidding();

    // Batched reveal: partial aggregate NOT revealed until complete.
    const revealGas: bigint[] = [];
    revealGas.push(await gasOf(await sale.write.revealTotal()));
    assert.equal(await sale.read.revealCursor(), 10n);
    assert.equal(await sale.read.totalRevealed(), false);
    while (!(await sale.read.totalRevealed())) revealGas.push(await gasOf(await sale.write.revealTotal()));
    assert.equal(await sale.read.revealCursor(), 50n);
    console.log(`    [scale] revealTotal ${revealGas.length} batches gasUsed=${revealGas.join(',')} (<=10 bidders each)`);

    const { clearValue, checkSignaturesArgs } = await fhevm.helpers.decryptPublicUint64WithSignatures({
      euint64: await sale.read.totalRaw(),
    });
    assert.equal(clearValue, 255n);

    const allocGas: bigint[] = [];
    allocGas.push(await gasOf(await sale.write.allocate([clearValue, checkSignaturesArgs.decryptionProof])));
    assert.equal(await sale.read.allocateCursor(), 5n);
    assert.equal(await sale.read.phase(), 1); // still Closed mid-batch
    while ((await sale.read.phase()) !== 2) allocGas.push(await gasOf(await sale.write.allocate([clearValue, checkSignaturesArgs.decryptionProof])));
    assert.equal(await sale.read.allocateCursor(), 50n);
    console.log(`    [scale] allocate ${allocGas.length} batches gasUsed=${allocGas.join(',')} (<=5 bidders each)`);

    // Spot-check allocations across tiers via voluntary claim-reveal +
    // public decrypt (impersonated mock bidders cannot sign permits).
    const expected = [3n, 1n, 0n];
    for (const i of [0, 1, 2]) {
      await sale.write.requestClaimReveal({ account: addrs[i] });
      const { clearValue: alloc } = await fhevm.helpers.decryptPublicUint64WithSignatures({
        euint64: await sale.read.allocationOf([addrs[i]]),
      });
      assert.equal(alloc, expected[i % 3], `bidder ${i}`);
    }
    const agg = await fhevm.helpers.decryptUint64({
      euint64: await sale.read.aggregate(), contractAddress: sale.address, userAddress: issuer.account.address,
    });
    assert.equal(agg, 68n);
    // Per-batch envelope: each <=10-bidder batch must stay well under a
    // typical 30M block gas limit (mock gas, planning envelope only).
    for (const g of [...revealGas, ...allocGas]) assert.ok(g < 15_000_000n, `batch gas ${g}`);
  });

  void it('desired clamp: oversized desired cannot overflow totalRaw', async function () {
    const [, a, b, c] = await viem.getWalletClients();
    const sale = await viem.deployContract('SealedCap',
      [100n, 10n, 5n, BigInt((await nowTs()) + 60), 3n, 0n]);
    // desired 9999 >> cap 100: clamped to 100 on ciphertext at bid time.
    await bid(sale, a.account.address, 12n, 9999n); // raw 100
    await bid(sale, b.account.address, 7n, 9999n);  // raw 50
    await bid(sale, c.account.address, 3n, 9999n);  // raw 0
    await connection.provider.request({ method: 'evm_increaseTime', params: [120] });
    await connection.provider.request({ method: 'evm_mine', params: [] });
    await sale.write.closeBidding();
    await sale.write.revealTotal();
    const { clearValue } = await fhevm.helpers.decryptPublicUint64WithSignatures({
      euint64: await sale.read.totalRaw(),
    });
    assert.equal(clearValue, 150n);
  });
});
