import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { network } from 'hardhat';

// Adversarial / delegation evidence for SealedCap (local FHE mock only).
// Delegated decrypt expression in fhevm helpers:
//   decryptUint64({ euint64, contractAddress: sale, userAddress: auditor,
//                   options: { delegatorAddress: auditorContext } })
// because the ACL tuple is (delegator=auditorContext, delegate=auditor,
// contractAddress=sale); contractAddress == delegator reverts in the ACL,
// so the sale itself cannot be both delegator and contractAddress.
void describe('SealedCap auditor delegation + adversarial', async function () {
  const connection = await network.create();
  const { fhevm, viem } = connection;
  const [issuer, a, b, c, auditor, stranger] = await viem.getWalletClients();
  const publicClient = await viem.getPublicClient();
  const ZERO = '0x0000000000000000000000000000000000000000';

  async function nowTs(): Promise<number> {
    return Number((await publicClient.getBlock()).timestamp);
  }
  async function advance(seconds: number) {
    await connection.provider.request({ method: 'evm_increaseTime', params: [seconds] });
    await connection.provider.request({ method: 'evm_mine', params: [] });
  }
  async function bid(sale: any, w: any, price: bigint, desired: bigint) {
    const ep = await fhevm.helpers.encryptUint64({ value: price, contractAddress: sale.address, userAddress: w.account.address });
    const ed = await fhevm.helpers.encryptUint64({ value: desired, contractAddress: sale.address, userAddress: w.account.address });
    return sale.write.submitBid([ep.externalEuint64, ep.inputProof, ed.externalEuint64, ed.inputProof], { account: w.account });
  }
  // cap 100, full>=10, half>=5, minBidders 3; bids (12,80)(7,80)(3,50)
  // => raw 80/40/0, totalRaw 120, allocations 66/33/0, aggregate 99.
  async function setupBidding() {
    const sale: any = await viem.deployContract('SealedCap', [100n, 10n, 5n, BigInt((await nowTs()) + 60), 3n, 0n]);
    await bid(sale, a, 12n, 80n);
    await bid(sale, b, 7n, 80n);
    await bid(sale, c, 3n, 50n);
    return sale;
  }
  async function setupRevealed() {
    const sale = await setupBidding();
    await advance(120);
    await sale.write.closeBidding();
    await sale.write.revealTotal();
    const { clearValue, checkSignaturesArgs } = await fhevm.helpers.decryptPublicUint64WithSignatures({
      euint64: await sale.read.totalRaw(),
    });
    assert.equal(clearValue, 120n);
    return { sale, clearValue, proof: checkSignaturesArgs.decryptionProof };
  }
  async function setupAllocated() {
    const { sale, clearValue, proof } = await setupRevealed();
    await sale.write.allocate([clearValue, proof]);
    assert.equal(await sale.read.phase(), 2); // Allocated
    return sale;
  }
  async function tryDecrypt(args: any): Promise<{ ok: boolean; value?: bigint; error?: string }> {
    try {
      return { ok: true, value: await fhevm.helpers.decryptUint64(args) };
    } catch (e: any) {
      return { ok: false, error: String(e?.message ?? e).slice(0, 300) };
    }
  }
  async function auditorDecrypt(sale: any, handle: any) {
    return tryDecrypt({
      euint64: handle,
      contractAddress: sale.address,
      userAddress: auditor.account.address,
      options: { delegatorAddress: await sale.read.auditorContext() },
    });
  }

  void it('delegation lifecycle: before fails, after succeeds, revoke fails again', async function () {
    const sale = await setupAllocated();
    const allocA = await sale.read.allocationOf([a.account.address]);
    const priceA = await sale.read.priceOf([a.account.address]);

    // state readback before grant
    assert.equal(await sale.read.auditorExpiry([auditor.account.address]), 0n);
    assert.equal(await sale.read.auditorDelegationExpiry([auditor.account.address]), 0n);
    assert.equal(await sale.read.isAuditorDelegated([auditor.account.address, allocA]), false);

    const before = await auditorDecrypt(sale, allocA);
    console.log('    [evidence] auditor decrypt before delegation:', JSON.stringify(before));
    assert.equal(before.ok, false);

    const expiry = BigInt((await nowTs()) + 3600);
    await sale.write.delegateAuditor([auditor.account.address, expiry]);
    assert.equal(await sale.read.auditorExpiry([auditor.account.address]), expiry);
    assert.equal(await sale.read.auditorDelegationExpiry([auditor.account.address]), expiry);
    assert.equal(await sale.read.isAuditorDelegated([auditor.account.address, allocA]), true);
    const events = await publicClient.getContractEvents({
      address: sale.address, abi: sale.abi, eventName: 'AuditorDelegated', fromBlock: 0n,
    });
    assert.equal(events.length, 1);
    assert.equal((events[0] as any).args.auditor.toLowerCase(), auditor.account.address.toLowerCase());
    assert.equal((events[0] as any).args.expiry, expiry);

    const after = await auditorDecrypt(sale, allocA);
    console.log('    [evidence] auditor decrypt after delegation:', JSON.stringify(after, (_, v) => (typeof v === 'bigint' ? v.toString() : v)));
    assert.equal(after.ok, true);
    assert.equal(after.value, 66n);
    // auditor scope also covers price and aggregate under the same tuple
    assert.equal((await auditorDecrypt(sale, priceA)).value, 12n);
    assert.equal((await auditorDecrypt(sale, await sale.read.aggregate())).value, 99n);
    // but a plain (non-delegated) decrypt as auditor still fails: the
    // auditor was never FHE.allow-ed on the handle directly.
    const plain = await tryDecrypt({ euint64: allocA, contractAddress: sale.address, userAddress: auditor.account.address });
    console.log('    [evidence] auditor plain decrypt (no delegator option):', JSON.stringify(plain));
    assert.equal(plain.ok, false);

    await sale.write.revokeAuditor([auditor.account.address]);
    assert.equal(await sale.read.auditorExpiry([auditor.account.address]), 0n);
    assert.equal(await sale.read.auditorDelegationExpiry([auditor.account.address]), 0n);
    assert.equal(await sale.read.isAuditorDelegated([auditor.account.address, allocA]), false);
    const revokedEvents = await publicClient.getContractEvents({
      address: sale.address, abi: sale.abi, eventName: 'AuditorRevoked', fromBlock: 0n,
    });
    assert.equal(revokedEvents.length, 1);

    const afterRevoke = await auditorDecrypt(sale, allocA);
    console.log('    [evidence] auditor decrypt after revoke:', JSON.stringify(afterRevoke));
    assert.equal(afterRevoke.ok, false);
  });

  void it('delegation expiry: decrypt fails after expiry, re-grant works', async function () {
    const sale = await setupAllocated();
    const allocB = await sale.read.allocationOf([b.account.address]);
    const expiry = BigInt((await nowTs()) + 120);
    await sale.write.delegateAuditor([auditor.account.address, expiry]);
    assert.equal((await auditorDecrypt(sale, allocB)).value, 33n);
    await advance(300);
    assert.equal(await sale.read.isAuditorDelegated([auditor.account.address, allocB]), false);
    // ACL entry remains as the (past) expiry timestamp until revoked/re-granted
    assert.equal(await sale.read.auditorDelegationExpiry([auditor.account.address]), expiry);
    const expired = await auditorDecrypt(sale, allocB);
    console.log('    [evidence] auditor decrypt after expiry:', JSON.stringify(expired));
    assert.equal(expired.ok, false);
    // re-grant with a fresh expiry restores access
    const expiry2 = BigInt((await nowTs()) + 3600);
    await sale.write.delegateAuditor([auditor.account.address, expiry2]);
    assert.equal((await auditorDecrypt(sale, allocB)).value, 33n);
    await sale.write.revokeAuditor([auditor.account.address]);
    assert.equal((await auditorDecrypt(sale, allocB)).ok, false);
  });

  void it('delegate/revoke guards: issuer-only, zero/self, expiry window, phase, not-delegated', async function () {
    const bidding = await setupBidding();
    const soon = BigInt((await nowTs()) + 3600);
    // no delegation while bidding is open (live sealed bids stay sealed)
    await assert.rejects(bidding.write.delegateAuditor([auditor.account.address, soon]), /bidding still open/);

    const sale = await setupAllocated();
    await assert.rejects(
      sale.write.delegateAuditor([auditor.account.address, soon], { account: stranger.account }), /only issuer/);
    await assert.rejects(sale.write.delegateAuditor([ZERO, soon]), /zero auditor/);
    await assert.rejects(sale.write.delegateAuditor([issuer.account.address, soon]), /issuer is not auditor/);
    await assert.rejects(sale.write.delegateAuditor([sale.address, soon]), /self delegation/);
    await assert.rejects(
      sale.write.delegateAuditor([await sale.read.auditorContext(), soon]), /self delegation/);
    await assert.rejects(
      sale.write.delegateAuditor([auditor.account.address, BigInt(await nowTs())]), /expiry in past/);
    await assert.rejects(
      sale.write.delegateAuditor([auditor.account.address, BigInt((await nowTs()) + 31 * 24 * 3600)]), /expiry too far/);
    await assert.rejects(sale.write.revokeAuditor([auditor.account.address]), /not delegated/);
    await assert.rejects(sale.write.revokeAuditor([ZERO]), /zero auditor/);
    // stranger cannot revoke an active delegation either
    await sale.write.delegateAuditor([auditor.account.address, soon]);
    await assert.rejects(
      sale.write.revokeAuditor([auditor.account.address], { account: stranger.account }), /only issuer/);
    await sale.write.revokeAuditor([auditor.account.address]);
  });

  void it('forged totalPlain allocate is rejected, correct allocate still works', async function () {
    const { sale, clearValue, proof } = await setupRevealed();
    // real proof, inflated total
    await assert.rejects(sale.write.allocate([clearValue + 1n, proof]));
    // real total, garbage proof
    await assert.rejects(sale.write.allocate([clearValue, '0x1234']));
    // deflated total with real proof (would over-allocate if accepted)
    await assert.rejects(sale.write.allocate([100n, proof]));
    assert.equal(await sale.read.phase(), 1); // still Closed, not poisoned
    await sale.write.allocate([clearValue, proof]);
    assert.equal(await sale.read.phase(), 2);
    const clear = await fhevm.helpers.decryptUint64({
      euint64: await sale.read.allocationOf([a.account.address]),
      contractAddress: sale.address, userAddress: a.account.address,
    });
    assert.equal(clear, 66n);
  });

  void it('repeat bid and issuer bid are rejected', async function () {
    const sale: any = await viem.deployContract('SealedCap', [100n, 10n, 5n, BigInt((await nowTs()) + 600), 3n, 0n]);
    await bid(sale, a, 12n, 80n);
    await assert.rejects(bid(sale, a, 20n, 999n), /first bid is final/);
    await assert.rejects(bid(sale, issuer, 12n, 80n), /issuer cannot bid/);
    assert.equal(await sale.read.bidderCount(), 1n);
  });

  void it('issuer and other bidders cannot decrypt a personal allocation', async function () {
    const sale = await setupAllocated();
    const allocA = await sale.read.allocationOf([a.account.address]);
    const byIssuer = await tryDecrypt({
      euint64: allocA, contractAddress: sale.address, userAddress: issuer.account.address,
    });
    console.log('    [evidence] issuer decrypt personal allocation:', JSON.stringify(byIssuer));
    assert.equal(byIssuer.ok, false);
    const byOther = await tryDecrypt({
      euint64: allocA, contractAddress: sale.address, userAddress: b.account.address,
    });
    console.log('    [evidence] other bidder decrypt personal allocation:', JSON.stringify(byOther));
    assert.equal(byOther.ok, false);
    const byStranger = await tryDecrypt({
      euint64: allocA, contractAddress: sale.address, userAddress: stranger.account.address,
    });
    assert.equal(byStranger.ok, false);
    // owner still can; issuer can decrypt only the aggregate
    assert.equal(await fhevm.helpers.decryptUint64({
      euint64: allocA, contractAddress: sale.address, userAddress: a.account.address,
    }), 66n);
    assert.equal(await fhevm.helpers.decryptUint64({
      euint64: await sale.read.aggregate(), contractAddress: sale.address, userAddress: issuer.account.address,
    }), 99n);
    // personal handle is not publicly decryptable either
    await assert.rejects(fhevm.helpers.decryptPublicUint64({ euint64: allocA }));
  });
});
