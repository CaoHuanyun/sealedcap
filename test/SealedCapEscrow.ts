import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { network } from 'hardhat';

// Escrow/claim adversarial evidence for SealedCap (local FHE mock).
// Deposit = 0.01 ETH (mock). Bids (12,80)(7,80)(3,50), cap 100,
// tiers 10/5 => raw 80/40/0, totalRaw 120, allocations 66/33/0.
void describe('SealedCap escrow/claim minimal loop', async function () {
  const connection = await network.create();
  const { fhevm, viem } = connection;
  const [issuer, a, b, c, stranger] = await viem.getWalletClients();
  const publicClient = await viem.getPublicClient();
  const DEPOSIT = 10_000_000_000_000_000n; // 0.01 ETH in wei (mock)
  const ZERO = '0x0000000000000000000000000000000000000000';

  async function nowTs(): Promise<number> {
    return Number((await publicClient.getBlock()).timestamp);
  }
  async function advance(seconds: number) {
    await connection.provider.request({ method: 'evm_increaseTime', params: [seconds] });
    await connection.provider.request({ method: 'evm_mine', params: [] });
  }
  async function deploy(deposit: bigint, minBidders = 3n): Promise<any> {
    return viem.deployContract('SealedCap', [100n, 10n, 5n, BigInt((await nowTs()) + 60), minBidders, deposit]);
  }
  async function bid(sale: any, w: any, price: bigint, desired: bigint, value: bigint) {
    const ep = await fhevm.helpers.encryptUint64({ value: price, contractAddress: sale.address, userAddress: w.account.address });
    const ed = await fhevm.helpers.encryptUint64({ value: desired, contractAddress: sale.address, userAddress: w.account.address });
    return sale.write.submitBid([ep.externalEuint64, ep.inputProof, ed.externalEuint64, ed.inputProof],
      { account: w.account, value });
  }
  async function expectRevert(label: string, fn: () => Promise<any>) {
    let err: any = null;
    try { await fn(); } catch (e: any) { err = e; }
    console.log('    [evidence] revert:', label, '-', String(err?.message ?? err).slice(0, 160));
    assert.ok(err, label + ' should revert');
  }
  async function setupAllocated(): Promise<any> {
    const sale = await deploy(DEPOSIT);
    await bid(sale, a, 12n, 80n, DEPOSIT);
    await bid(sale, b, 7n, 80n, DEPOSIT);
    await bid(sale, c, 3n, 50n, DEPOSIT);
    assert.equal(await publicClient.getBalance({ address: sale.address }), 3n * DEPOSIT);
    await advance(120);
    await sale.write.closeBidding();
    await sale.write.revealTotal();
    const { clearValue, checkSignaturesArgs } = await fhevm.helpers.decryptPublicUint64WithSignatures({
      euint64: await sale.read.totalRaw(),
    });
    assert.equal(clearValue, 120n);
    await sale.write.allocate([clearValue, checkSignaturesArgs.decryptionProof]);
    assert.equal(await sale.read.phase(), 2); // Allocated
    return sale;
  }
  async function publicDecryptAllocation(sale: any, w: any) {
    return fhevm.helpers.decryptPublicUint64WithSignatures({
      euint64: await sale.read.allocationOf([w.account.address]),
    });
  }

  void it('exact deposit enforced; zero-deposit sale stays legacy', async function () {
    const sale = await deploy(DEPOSIT);
    await expectRevert('bid with 0 wei on deposit sale', () => bid(sale, a, 12n, 80n, 0n));
    await expectRevert('bid with deposit-1 wei', () => bid(sale, a, 12n, 80n, DEPOSIT - 1n));
    await expectRevert('bid with deposit+1 wei', () => bid(sale, a, 12n, 80n, DEPOSIT + 1n));
    assert.equal(await sale.read.bidderCount(), 0n);
    await bid(sale, a, 12n, 80n, DEPOSIT);
    assert.equal(await publicClient.getBalance({ address: sale.address }), DEPOSIT);
    assert.equal(await sale.read.depositAmount(), DEPOSIT);

    const legacy = await deploy(0n);
    await expectRevert('bid with value on zero-deposit sale', () => bid(legacy, a, 12n, 80n, 1n));
    await bid(legacy, a, 12n, 80n, 0n);
    assert.equal(await legacy.read.bidderCount(), 1n);
    assert.equal(await publicClient.getBalance({ address: legacy.address }), 0n);
  });

  void it('claim mints 66, deposit to issuer; zero claim refunds; forged/repeat/stranger rejected', async function () {
    const sale = await setupAllocated();

    // claim without voluntary reveal first, and by a non-bidder
    await expectRevert('claim before requestClaimReveal', () =>
      sale.write.claim([66n, '0x1234'], { account: a.account }));
    await expectRevert('stranger requestClaimReveal', () =>
      sale.write.requestClaimReveal({ account: stranger.account }));
    await expectRevert('stranger claim', () =>
      sale.write.claim([0n, '0x1234'], { account: stranger.account }));
    await expectRevert('claimRefund in Allocated phase', () =>
      sale.write.claimRefund({ account: a.account }));

    await sale.write.requestClaimReveal({ account: a.account });
    assert.equal(await sale.read.claimRevealRequested([a.account.address]), true);
    await expectRevert('second requestClaimReveal', () =>
      sale.write.requestClaimReveal({ account: a.account }));
    const decA = await publicDecryptAllocation(sale, a);
    assert.equal(decA.clearValue, 66n);
    const proofA = decA.checkSignaturesArgs.decryptionProof;

    // forged allocation value with the real proof, garbage proof, and
    // another bidder replaying a's proof against their own handle
    await expectRevert('claim forged allocation 67 with real proof', () =>
      sale.write.claim([67n, proofA], { account: a.account }));
    await expectRevert('claim 66 with garbage proof', () =>
      sale.write.claim([66n, '0x1234'], { account: a.account }));
    await sale.write.requestClaimReveal({ account: b.account });
    await expectRevert("b claims 66 with a's proof", () =>
      sale.write.claim([66n, proofA], { account: b.account }));
    assert.equal(await sale.read.claimed([a.account.address]), false);

    await sale.write.claim([66n, proofA], { account: a.account });
    assert.equal(await sale.read.claimed([a.account.address]), true);
    assert.equal(await sale.read.balanceOf([a.account.address]), 66n);
    assert.equal(await sale.read.totalSupply(), 66n);
    assert.equal(await sale.read.issuerProceeds(), DEPOSIT);
    // deposit stays escrowed until issuer withdraws; b+c deposits untouched
    assert.equal(await publicClient.getBalance({ address: sale.address }), 3n * DEPOSIT);
    await expectRevert('repeat claim', () =>
      sale.write.claim([66n, proofA], { account: a.account }));

    // minimal token ledger
    await sale.write.transfer([b.account.address, 6n], { account: a.account });
    assert.equal(await sale.read.balanceOf([a.account.address]), 60n);
    assert.equal(await sale.read.balanceOf([b.account.address]), 6n);
    await expectRevert('transfer above balance', () =>
      sale.write.transfer([b.account.address, 61n], { account: a.account }));
    await expectRevert('transfer to zero address', () =>
      sale.write.transfer([ZERO, 1n], { account: a.account }));

    // zero-allocation bidder: claim refunds the full deposit, mints 0
    await sale.write.requestClaimReveal({ account: c.account });
    const decC = await publicDecryptAllocation(sale, c);
    assert.equal(decC.clearValue, 0n);
    const balBefore = await publicClient.getBalance({ address: c.account.address });
    const hash = await sale.write.claim([0n, decC.checkSignaturesArgs.decryptionProof], { account: c.account });
    const receipt = await publicClient.getTransactionReceipt({ hash });
    const balAfter = await publicClient.getBalance({ address: c.account.address });
    assert.equal(balAfter - balBefore, DEPOSIT - receipt.gasUsed * receipt.effectiveGasPrice);
    assert.equal(await sale.read.balanceOf([c.account.address]), 0n);
    assert.equal(await publicClient.getBalance({ address: sale.address }), 2n * DEPOSIT);

    // issuer proceeds: only issuer, exactly once, b's deposit stays escrowed
    await expectRevert('non-issuer withdrawProceeds', () =>
      sale.write.withdrawProceeds({ account: a.account }));
    const issuerBefore = await publicClient.getBalance({ address: issuer.account.address });
    const wHash = await sale.write.withdrawProceeds({ account: issuer.account });
    const wReceipt = await publicClient.getTransactionReceipt({ hash: wHash });
    const issuerAfter = await publicClient.getBalance({ address: issuer.account.address });
    assert.equal(issuerAfter - issuerBefore, DEPOSIT - wReceipt.gasUsed * wReceipt.effectiveGasPrice);
    assert.equal(await sale.read.issuerProceeds(), 0n);
    assert.equal(await publicClient.getBalance({ address: sale.address }), DEPOSIT); // b unclaimed
    await expectRevert('second withdrawProceeds (empty)', () =>
      sale.write.withdrawProceeds({ account: issuer.account }));
  });

  void it('cancelled sale refunds full deposit once, claim paths closed', async function () {
    const sale = await deploy(DEPOSIT);
    await bid(sale, a, 12n, 80n, DEPOSIT);
    await advance(120);
    await sale.write.closeBidding();
    await sale.write.revealTotal();
    assert.equal(await sale.read.phase(), 3); // Cancelled
    await expectRevert('claim in Cancelled phase', () =>
      sale.write.claim([0n, '0x1234'], { account: a.account }));
    await expectRevert('requestClaimReveal in Cancelled phase', () =>
      sale.write.requestClaimReveal({ account: a.account }));
    await expectRevert('stranger claimRefund', () =>
      sale.write.claimRefund({ account: stranger.account }));
    await expectRevert('withdrawProceeds with no proceeds', () =>
      sale.write.withdrawProceeds({ account: issuer.account }));

    const balBefore = await publicClient.getBalance({ address: a.account.address });
    const hash = await sale.write.claimRefund({ account: a.account });
    const receipt = await publicClient.getTransactionReceipt({ hash });
    const balAfter = await publicClient.getBalance({ address: a.account.address });
    assert.equal(balAfter - balBefore, DEPOSIT - receipt.gasUsed * receipt.effectiveGasPrice);
    assert.equal(await sale.read.refundClaimed([a.account.address]), true);
    assert.equal(await publicClient.getBalance({ address: sale.address }), 0n);
    await expectRevert('repeat claimRefund', () =>
      sale.write.claimRefund({ account: a.account }));
  });

  void it('reentrant refund pays exactly once (cancel path)', async function () {
    const sale = await deploy(DEPOSIT);
    const probe: any = await viem.deployContract('SealedCapReentrancyProbe', []);
    await probe.write.setSale([sale.address, 1]);
    const ep = await fhevm.helpers.encryptUint64({ value: 12n, contractAddress: sale.address, userAddress: probe.address });
    const ed = await fhevm.helpers.encryptUint64({ value: 80n, contractAddress: sale.address, userAddress: probe.address });
    await probe.write.bid([ep.externalEuint64, ep.inputProof, ed.externalEuint64, ed.inputProof],
      { account: a.account, value: DEPOSIT });
    await advance(120);
    await sale.write.closeBidding();
    await sale.write.revealTotal(); // 1 < minBidders 3 => Cancelled
    assert.equal(await sale.read.phase(), 3);
    await probe.write.claimRefund({ account: a.account });
    assert.ok((await probe.read.reentryAttempts()) >= 1n);
    assert.equal(await probe.read.received(), DEPOSIT); // exactly once
    assert.equal(await publicClient.getBalance({ address: sale.address }), 0n);
  });

  void it('reentrant zero-allocation claim refunds exactly once', async function () {
    const sale = await deploy(DEPOSIT);
    const probe: any = await viem.deployContract('SealedCapReentrancyProbe', []);
    await probe.write.setSale([sale.address, 2]);
    await bid(sale, a, 12n, 80n, DEPOSIT);
    await bid(sale, b, 7n, 80n, DEPOSIT);
    const ep = await fhevm.helpers.encryptUint64({ value: 3n, contractAddress: sale.address, userAddress: probe.address });
    const ed = await fhevm.helpers.encryptUint64({ value: 50n, contractAddress: sale.address, userAddress: probe.address });
    await probe.write.bid([ep.externalEuint64, ep.inputProof, ed.externalEuint64, ed.inputProof],
      { account: a.account, value: DEPOSIT });
    await advance(120);
    await sale.write.closeBidding();
    await sale.write.revealTotal();
    const { clearValue, checkSignaturesArgs } = await fhevm.helpers.decryptPublicUint64WithSignatures({
      euint64: await sale.read.totalRaw(),
    });
    assert.equal(clearValue, 120n);
    await sale.write.allocate([clearValue, checkSignaturesArgs.decryptionProof]);
    await probe.write.requestClaimReveal({ account: a.account });
    const dec = await fhevm.helpers.decryptPublicUint64WithSignatures({
      euint64: await sale.read.allocationOf([probe.address]),
    });
    assert.equal(dec.clearValue, 0n);
    await probe.write.claim([0n, dec.checkSignaturesArgs.decryptionProof], { account: a.account });
    assert.ok((await probe.read.reentryAttempts()) >= 1n);
    assert.equal(await probe.read.received(), DEPOSIT); // exactly once
    assert.equal(await sale.read.claimed([probe.address]), true);
    assert.equal(await publicClient.getBalance({ address: sale.address }), 2n * DEPOSIT);
  });
});
