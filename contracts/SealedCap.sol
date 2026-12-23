// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {FHE, euint64, ebool, externalEuint64} from "@fhevm/solidity/lib/FHE.sol";
import {ZamaMultiChainConfig} from "@fhevm/solidity/config/ZamaConfig.sol";

/// @title SealedCapAuditorContext — per-sale delegation delegator
/// @notice Why this contract exists: ACL user-decryption delegation is a
/// tuple (delegator, delegate, contractAddress) and the ACL reverts when
/// contractAddress == delegator (SenderCannotBeContractAddress), so a sale
/// contract cannot delegate decryption rights scoped to itself. It also
/// requires BOTH delegator and contractAddress to be persistently allowed
/// on a handle (isHandleDelegatedForUserDecryption). So each sale deploys
/// one context contract: auditable handles are FHE.allow-ed to it (it has
/// no key and no handle-taking functions, so it cannot decrypt anything
/// itself), and it is the delegator while the sale is the contractAddress:
/// FHE.delegateUserDecryption(auditor, sale, expiry). One context per sale
/// keeps the delegation scope to exactly this sale. Only the sale that
/// deployed it may trigger delegate/revoke, and the sale gates that to the
/// issuer.
contract SealedCapAuditorContext is ZamaMultiChainConfig {
    address public immutable sale;

    constructor() {
        sale = msg.sender;
    }

    function delegate(address auditor, uint64 expiry) external {
        require(msg.sender == sale, "only sale");
        FHE.delegateUserDecryption(auditor, sale, expiry);
    }

    function revoke(address auditor) external {
        require(msg.sender == sale, "only sale");
        FHE.revokeUserDecryptionDelegation(auditor, sale);
    }
}

/// @title SealedCap — sealed-bid allocation, total public / individual sealed
/// @notice User-approved design (2026-12-23): after close, ONLY the aggregate
/// totalRaw is publicly decrypted; allocation scales via mulDiv with the
/// revealed total as PLAINTEXT divisor (encrypted division does not exist).
/// Individual price/desired/raw/allocation stay sealed. Below minBidders the
/// sale cancels with no reveal. An auditor can be granted time-boxed,
/// revocable user-decryption delegation (see SealedCapAuditorContext);
/// personal handles are never FHE.allow-ed to the issuer or the auditor
/// directly, so neither can decrypt them outside an active delegation.
/// @notice Minimal economic loop (escrow/claim, NOT production-grade): each
/// bid escrows exactly `depositAmount` wei (0 = legacy no-deposit sale).
/// Cancelled => claimRefund() returns the full deposit. Allocated => a
/// bidder may claim(): claiming is VOLUNTARY and the ONLY step that makes
/// the claimer's OWN allocation publicly decryptable (requestClaimReveal),
/// because the contract must verify the plaintext allocation against the
/// KMS signatures (FHE.checkSignatures) before minting. Price/desired/raw
/// and every non-claiming bidder's allocation stay sealed; a claimer
/// publicly reveals only their own allocation, by their own choice, and
/// that reveal is irreversible. On claim the allocation is minted into a
/// minimal token ledger (balanceOf/transfer/totalSupply; not a full
/// ERC20 — no approve/transferFrom), the deposit goes to the issuer's
/// withdrawable proceeds if allocation > 0, and is refunded to the bidder
/// if allocation == 0. No partial fills, no price-proportional payment,
/// no claim deadline: this is a minimal closed loop for the demo sale,
/// not a production token-sale settlement.
contract SealedCap is ZamaMultiChainConfig {
    enum Phase { Bidding, Closed, Allocated, Cancelled }

    /// @notice Hard cap on one auditor delegation window (time-boxed audit).
    uint64 public constant MAX_AUDITOR_DELEGATION = 30 days;
    /// @notice Hard sale-size guard: reveal/allocate are O(n) FHE loops, so
    /// one sale accepts at most MAX_BIDDERS bids and each reveal/allocate
    /// call processes at most BATCH_SIZE bidders (call repeatedly until
    /// totalRevealed / phase==Allocated). Measured in
    /// test/SealedCapScale.ts (50-bidder mock benchmark).
    uint256 public constant MAX_BIDDERS = 200;
    uint256 public constant BATCH_SIZE = 10;
    /// @notice allocate (mulDiv per bidder) is HCU-heavier than reveal:
    /// measured mock HCU limit rejects 10/tx, so allocate batches at 5.
    uint256 public constant ALLOCATE_BATCH_SIZE = 5;

    address public immutable issuer;
    uint64 public immutable supplyCap;
    uint64 public immutable tierFullPrice;
    uint64 public immutable tierHalfPrice;
    uint64 public immutable biddingDeadline;
    uint64 public immutable minBidders;
    /// @notice Exact wei escrowed per bid (0 = legacy no-deposit sale).
    uint256 public immutable depositAmount;
    /// @notice Per-sale delegation delegator (see SealedCapAuditorContext).
    SealedCapAuditorContext public immutable auditorContext;
    Phase public phase;
    address[] public bidders;
    euint64 public totalRaw;
    euint64 public aggregate;
    bool public totalRevealed;
    /// @notice Batched reveal/allocate cursors (next bidder index).
    uint256 public revealCursor;
    uint256 public allocateCursor;
    /// @notice totalPlain verified on the first allocate batch; later
    /// batches must present the same value (proof re-verified each call).
    uint64 private verifiedTotalPlain;
    bool private allocateStarted;

    struct Bid { euint64 price; euint64 desired; euint64 raw; euint64 allocation; bool exists; }
    mapping(address => Bid) private bids;
    /// @notice Mirror of the ACL delegation expiry per auditor (0 = none),
    /// for cheap state readback; the ACL entry is authoritative and is
    /// exposed via auditorDelegationExpiry().
    mapping(address => uint64) public auditorExpiry;
    /// @notice Claim state per bidder (Allocated phase, one claim ever).
    mapping(address => bool) public claimed;
    /// @notice Refund state per bidder (Cancelled phase, one refund ever).
    mapping(address => bool) public refundClaimed;
    /// @notice Whether the bidder voluntarily made their OWN allocation
    /// publicly decryptable to claim (see requestClaimReveal).
    mapping(address => bool) public claimRevealRequested;
    /// @notice Deposits of allocation>0 claimers, withdrawable by issuer.
    uint256 public issuerProceeds;
    // Minimal allocation-token ledger (not a full ERC20: no allowances).
    string public constant name = "SealedCap Allocation";
    string public constant symbol = "SCAP";
    uint8 public constant decimals = 0;
    uint256 public totalSupply;
    mapping(address => uint256) public balanceOf;
    bool private locked;

    event BidSubmitted(address indexed bidder, uint256 deposit);
    event ClaimRevealRequested(address indexed bidder);
    event Claimed(address indexed bidder, uint64 allocation, uint256 depositToIssuer, uint256 depositRefunded);
    event RefundClaimed(address indexed bidder, uint256 amount);
    event ProceedsWithdrawn(address indexed issuer, uint256 amount);
    event Transfer(address indexed from, address indexed to, uint256 value);
    event TotalRawRevealed(uint64 totalPlain);
    event Allocated();
    event Cancelled();
    event AuditorDelegated(address indexed auditor, uint64 expiry);
    event AuditorRevoked(address indexed auditor);

    modifier nonReentrant() {
        require(!locked, "reentrant");
        locked = true;
        _;
        locked = false;
    }

    constructor(uint64 cap_, uint64 full_, uint64 half_, uint64 deadline_, uint64 minBidders_, uint256 depositAmount_) {
        require(half_ > 0 && half_ < full_, "tiers");
        require(deadline_ > block.timestamp, "deadline");
        require(minBidders_ >= 3, "minBidders>=3");
        // totalRaw sums <=MAX_BIDDERS clamped raws (each <= cap): keep the
        // euint64 aggregate provably below overflow.
        require(cap_ > 0 && cap_ <= type(uint64).max / MAX_BIDDERS, "cap range");
        issuer = msg.sender;
        supplyCap = cap_; tierFullPrice = full_; tierHalfPrice = half_;
        biddingDeadline = deadline_; minBidders = minBidders_;
        depositAmount = depositAmount_;
        phase = Phase.Bidding;
        auditorContext = new SealedCapAuditorContext();
    }

    function submitBid(externalEuint64 encPrice, bytes calldata proofPrice, externalEuint64 encDesired, bytes calldata proofDesired) external payable {
        require(msg.value == depositAmount, "deposit");
        require(phase == Phase.Bidding && block.timestamp < biddingDeadline, "closed");
        require(msg.sender != issuer, "issuer cannot bid");
        require(!bids[msg.sender].exists, "first bid is final");
        require(bidders.length < MAX_BIDDERS, "sale full");
        euint64 price = FHE.fromExternal(encPrice, proofPrice);
        // Clamp desired to supplyCap on ciphertext: nobody can be
        // allocated more than the cap, and the clamp bounds totalRaw
        // (overflow guard, see constructor cap range).
        euint64 desired = FHE.min(FHE.fromExternal(encDesired, proofDesired), supplyCap);
        bids[msg.sender] = Bid(price, desired, FHE.asEuint64(0), FHE.asEuint64(0), true);
        bidders.push(msg.sender);
        FHE.allowThis(price); FHE.allowThis(desired);
        FHE.allow(price, msg.sender); FHE.allow(desired, msg.sender);
        // Auditor scope: persistently allowed to the keyless per-sale
        // context only; an auditor still needs an active, unexpired
        // delegation tuple to decrypt (see delegateAuditor).
        FHE.allow(price, address(auditorContext));
        FHE.allow(desired, address(auditorContext));
        emit BidSubmitted(msg.sender, msg.value);
    }

    function closeBidding() external {
        require(phase == Phase.Bidding && block.timestamp >= biddingDeadline, "early");
        phase = Phase.Closed;
    }

    /// @notice Batched: each call tiers at most BATCH_SIZE bidders into
    /// the encrypted totalRaw accumulator. Call repeatedly until
    /// totalRevealed==true (only then is totalRaw publicly decryptable;
    /// a partial aggregate is never revealed). Below minBidders the
    /// first call cancels with no reveal.
    function revealTotal() external {
        require(phase == Phase.Closed && !totalRevealed, "phase");
        if (bidders.length < minBidders) { phase = Phase.Cancelled; emit Cancelled(); return; }
        euint64 total = revealCursor == 0 ? FHE.asEuint64(0) : totalRaw;
        uint256 end = revealCursor + BATCH_SIZE;
        if (end > bidders.length) end = bidders.length;
        for (uint256 i = revealCursor; i < end; i++) {
            Bid storage bid = bids[bidders[i]];
            bid.raw = FHE.select(
                FHE.ge(bid.price, tierFullPrice), bid.desired,
                FHE.select(FHE.ge(bid.price, tierHalfPrice), FHE.div(bid.desired, 2), FHE.asEuint64(0)));
            FHE.allowThis(bid.raw);
            FHE.allow(bid.raw, address(auditorContext));
            total = FHE.add(total, bid.raw);
        }
        revealCursor = end;
        totalRaw = total;
        FHE.allowThis(total);
        if (end == bidders.length) {
            FHE.makePubliclyDecryptable(total);
            totalRevealed = true;
        }
    }

    /// @notice Batched: each call allocates at most BATCH_SIZE bidders.
    /// The KMS proof for totalPlain is re-verified on every call and the
    /// value must match the first batch. Call repeatedly until
    /// phase==Allocated; aggregate ACL is granted only on completion.
    function allocate(uint64 totalPlain, bytes calldata signatures) external {
        require(phase == Phase.Closed && totalRevealed, "reveal first");
        bytes32[] memory handles = new bytes32[](1);
        handles[0] = euint64.unwrap(totalRaw);
        FHE.checkSignatures(handles, abi.encode(totalPlain), signatures);
        if (!allocateStarted) {
            allocateStarted = true;
            verifiedTotalPlain = totalPlain;
            emit TotalRawRevealed(totalPlain);
        } else {
            require(totalPlain == verifiedTotalPlain, "total mismatch");
        }
        euint64 agg = allocateCursor == 0 ? FHE.asEuint64(0) : aggregate;
        bool over = totalPlain > supplyCap;
        uint256 end = allocateCursor + ALLOCATE_BATCH_SIZE;
        if (end > bidders.length) end = bidders.length;
        for (uint256 i = allocateCursor; i < end; i++) {
            Bid storage bid = bids[bidders[i]];
            bid.allocation = over ? FHE.mulDiv(bid.raw, supplyCap, totalPlain) : bid.raw;
            FHE.allowThis(bid.allocation);
            FHE.allow(bid.allocation, bidders[i]);
            FHE.allow(bid.allocation, address(auditorContext));
            agg = FHE.add(agg, bid.allocation);
        }
        allocateCursor = end;
        aggregate = agg;
        FHE.allowThis(agg);
        if (end == bidders.length) {
            FHE.allow(agg, issuer);
            FHE.allow(agg, address(auditorContext));
            phase = Phase.Allocated;
            emit Allocated();
        }
    }

    /// @notice Voluntarily make ONLY your own allocation publicly
    /// decryptable so you can claim. Irreversible: after this, anyone can
    /// public-decrypt your allocation (price/desired/raw and other
    /// bidders stay sealed). Required before claim(); never required to
    /// keep your allocation sealed — unclaimed allocations stay sealed
    /// and their deposit stays escrowed.
    function requestClaimReveal() external {
        require(phase == Phase.Allocated, "not allocated");
        require(bids[msg.sender].exists, "not a bidder");
        require(!claimed[msg.sender], "already claimed");
        require(!claimRevealRequested[msg.sender], "reveal already requested");
        claimRevealRequested[msg.sender] = true;
        FHE.makePubliclyDecryptable(bids[msg.sender].allocation);
        emit ClaimRevealRequested(msg.sender);
    }

    /// @notice Claim your allocation: the KMS signatures must prove
    /// `allocationPlain` is the public decryption of YOUR allocation
    /// handle (forged values / other bidders' proofs revert in
    /// checkSignatures). Mints allocation units to your token balance;
    /// deposit goes to issuer proceeds if allocation > 0, else refunded.
    function claim(uint64 allocationPlain, bytes calldata signatures) external nonReentrant {
        require(phase == Phase.Allocated, "not allocated");
        require(bids[msg.sender].exists, "not a bidder");
        require(!claimed[msg.sender], "already claimed");
        require(claimRevealRequested[msg.sender], "reveal first");
        bytes32[] memory handles = new bytes32[](1);
        handles[0] = euint64.unwrap(bids[msg.sender].allocation);
        FHE.checkSignatures(handles, abi.encode(allocationPlain), signatures);
        // Effects before any external call (CEI + reentrancy guard).
        claimed[msg.sender] = true;
        uint256 toIssuer = 0;
        uint256 refunded = 0;
        if (allocationPlain > 0) {
            balanceOf[msg.sender] += allocationPlain;
            totalSupply += allocationPlain;
            emit Transfer(address(0), msg.sender, allocationPlain);
            toIssuer = depositAmount;
            issuerProceeds += depositAmount;
        } else {
            refunded = depositAmount;
        }
        emit Claimed(msg.sender, allocationPlain, toIssuer, refunded);
        if (refunded > 0) {
            (bool ok, ) = msg.sender.call{value: refunded}("");
            require(ok, "refund failed");
        }
    }

    /// @notice Cancelled sale (below minBidders, nothing revealed):
    /// full deposit back, once per bidder.
    function claimRefund() external nonReentrant {
        require(phase == Phase.Cancelled, "not cancelled");
        require(bids[msg.sender].exists, "not a bidder");
        require(!refundClaimed[msg.sender], "already refunded");
        refundClaimed[msg.sender] = true;
        emit RefundClaimed(msg.sender, depositAmount);
        if (depositAmount > 0) {
            (bool ok, ) = msg.sender.call{value: depositAmount}("");
            require(ok, "refund failed");
        }
    }

    /// @notice Issuer withdraws deposits accrued from allocation>0
    /// claimers. Unclaimed deposits stay escrowed in the sale.
    function withdrawProceeds() external nonReentrant {
        require(msg.sender == issuer, "only issuer");
        uint256 amount = issuerProceeds;
        require(amount > 0, "no proceeds");
        issuerProceeds = 0;
        emit ProceedsWithdrawn(issuer, amount);
        (bool ok, ) = issuer.call{value: amount}("");
        require(ok, "withdraw failed");
    }

    /// @notice Minimal token transfer (no allowances in this ledger).
    function transfer(address to, uint256 value) external returns (bool) {
        require(to != address(0), "zero address");
        require(balanceOf[msg.sender] >= value, "insufficient balance");
        balanceOf[msg.sender] -= value;
        balanceOf[to] += value;
        emit Transfer(msg.sender, to, value);
        return true;
    }

    /// @notice Grant `auditor` time-boxed delegated user decryption of this
    /// sale's auditable handles (price/desired/raw/allocation/aggregate).
    /// Issuer-only. The ACL additionally enforces: expiry in the future,
    /// expiry different from the current value, and at most one
    /// delegate/revoke per block per (delegator, auditor, sale) tuple.
    function delegateAuditor(address auditor, uint64 expiry) external {
        require(msg.sender == issuer, "only issuer");
        // No delegated decryption while bidding is open: an auditor (or a
        // colluding issuer via a sock-puppet auditor) must not be able to
        // read live sealed bids. Audit is post-close by construction.
        require(phase != Phase.Bidding, "bidding still open");
        require(auditor != address(0), "zero auditor");
        require(auditor != issuer, "issuer is not auditor");
        require(auditor != address(this) && auditor != address(auditorContext), "self delegation");
        require(expiry > block.timestamp, "expiry in past");
        require(expiry <= block.timestamp + MAX_AUDITOR_DELEGATION, "expiry too far");
        auditorContext.delegate(auditor, expiry);
        auditorExpiry[auditor] = expiry;
        emit AuditorDelegated(auditor, expiry);
    }

    /// @notice Revoke an auditor's delegation immediately. Issuer-only.
    /// Reverts if no delegation was ever granted (ACL NotDelegatedYet) or
    /// if a delegate/revoke for the same tuple already happened this block.
    function revokeAuditor(address auditor) external {
        require(msg.sender == issuer, "only issuer");
        require(auditor != address(0), "zero auditor");
        require(auditorExpiry[auditor] != 0, "not delegated");
        auditorContext.revoke(auditor);
        auditorExpiry[auditor] = 0;
        emit AuditorRevoked(auditor);
    }

    /// @notice Authoritative ACL expiry for (context, auditor, this sale):
    /// 0 = no active delegation entry, otherwise the expiry timestamp
    /// (an entry in the past is expired and no longer decryptable).
    function auditorDelegationExpiry(address auditor) external view returns (uint64) {
        return FHE.getDelegatedUserDecryptionExpirationDate(address(auditorContext), auditor, address(this));
    }

    /// @notice Whether `auditor` may currently delegated-decrypt `handle`
    /// in this sale's context (active delegation + both ACL allows).
    function isAuditorDelegated(address auditor, euint64 handle) external view returns (bool) {
        return FHE.isDelegatedForUserDecryption(address(auditorContext), auditor, address(this), euint64.unwrap(handle));
    }

    // Handle getters: handles are public ciphertext ids (allocationOf
    // already exposed them); decryption still requires ACL permission.
    function priceOf(address bidder) external view returns (euint64) { return bids[bidder].price; }
    function desiredOf(address bidder) external view returns (euint64) { return bids[bidder].desired; }
    function rawOf(address bidder) external view returns (euint64) { return bids[bidder].raw; }
    function allocationOf(address bidder) external view returns (euint64) { return bids[bidder].allocation; }
    function bidderCount() external view returns (uint256) { return bidders.length; }
}
