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
contract SealedCap is ZamaMultiChainConfig {
    enum Phase { Bidding, Closed, Allocated, Cancelled }

    /// @notice Hard cap on one auditor delegation window (time-boxed audit).
    uint64 public constant MAX_AUDITOR_DELEGATION = 30 days;

    address public immutable issuer;
    uint64 public immutable supplyCap;
    uint64 public immutable tierFullPrice;
    uint64 public immutable tierHalfPrice;
    uint64 public immutable biddingDeadline;
    uint64 public immutable minBidders;
    /// @notice Per-sale delegation delegator (see SealedCapAuditorContext).
    SealedCapAuditorContext public immutable auditorContext;
    Phase public phase;
    address[] public bidders;
    euint64 public totalRaw;
    euint64 public aggregate;
    bool public totalRevealed;

    struct Bid { euint64 price; euint64 desired; euint64 raw; euint64 allocation; bool exists; }
    mapping(address => Bid) private bids;
    /// @notice Mirror of the ACL delegation expiry per auditor (0 = none),
    /// for cheap state readback; the ACL entry is authoritative and is
    /// exposed via auditorDelegationExpiry().
    mapping(address => uint64) public auditorExpiry;

    event BidSubmitted(address indexed bidder);
    event TotalRawRevealed(uint64 totalPlain);
    event Allocated();
    event Cancelled();
    event AuditorDelegated(address indexed auditor, uint64 expiry);
    event AuditorRevoked(address indexed auditor);

    constructor(uint64 cap_, uint64 full_, uint64 half_, uint64 deadline_, uint64 minBidders_) {
        require(half_ > 0 && half_ < full_, "tiers");
        require(deadline_ > block.timestamp, "deadline");
        require(minBidders_ >= 1, "minBidders");
        issuer = msg.sender;
        supplyCap = cap_; tierFullPrice = full_; tierHalfPrice = half_;
        biddingDeadline = deadline_; minBidders = minBidders_;
        phase = Phase.Bidding;
        auditorContext = new SealedCapAuditorContext();
    }

    function submitBid(externalEuint64 encPrice, bytes calldata proofPrice, externalEuint64 encDesired, bytes calldata proofDesired) external {
        require(phase == Phase.Bidding && block.timestamp < biddingDeadline, "closed");
        require(msg.sender != issuer, "issuer cannot bid");
        require(!bids[msg.sender].exists, "first bid is final");
        euint64 price = FHE.fromExternal(encPrice, proofPrice);
        euint64 desired = FHE.fromExternal(encDesired, proofDesired);
        bids[msg.sender] = Bid(price, desired, FHE.asEuint64(0), FHE.asEuint64(0), true);
        bidders.push(msg.sender);
        FHE.allowThis(price); FHE.allowThis(desired);
        FHE.allow(price, msg.sender); FHE.allow(desired, msg.sender);
        // Auditor scope: persistently allowed to the keyless per-sale
        // context only; an auditor still needs an active, unexpired
        // delegation tuple to decrypt (see delegateAuditor).
        FHE.allow(price, address(auditorContext));
        FHE.allow(desired, address(auditorContext));
        emit BidSubmitted(msg.sender);
    }

    function closeBidding() external {
        require(phase == Phase.Bidding && block.timestamp >= biddingDeadline, "early");
        phase = Phase.Closed;
    }

    function revealTotal() external {
        require(phase == Phase.Closed && !totalRevealed, "phase");
        if (bidders.length < minBidders) { phase = Phase.Cancelled; emit Cancelled(); return; }
        euint64 total = FHE.asEuint64(0);
        for (uint256 i = 0; i < bidders.length; i++) {
            Bid storage bid = bids[bidders[i]];
            bid.raw = FHE.select(
                FHE.ge(bid.price, tierFullPrice), bid.desired,
                FHE.select(FHE.ge(bid.price, tierHalfPrice), FHE.div(bid.desired, 2), FHE.asEuint64(0)));
            FHE.allowThis(bid.raw);
            FHE.allow(bid.raw, address(auditorContext));
            total = FHE.add(total, bid.raw);
        }
        totalRaw = total;
        FHE.allowThis(total);
        FHE.makePubliclyDecryptable(total);
        totalRevealed = true;
    }

    function allocate(uint64 totalPlain, bytes calldata signatures) external {
        require(phase == Phase.Closed && totalRevealed, "reveal first");
        bytes32[] memory handles = new bytes32[](1);
        handles[0] = euint64.unwrap(totalRaw);
        FHE.checkSignatures(handles, abi.encode(totalPlain), signatures);
        emit TotalRawRevealed(totalPlain);
        euint64 agg = FHE.asEuint64(0);
        bool over = totalPlain > supplyCap;
        for (uint256 i = 0; i < bidders.length; i++) {
            Bid storage bid = bids[bidders[i]];
            bid.allocation = over ? FHE.mulDiv(bid.raw, supplyCap, totalPlain) : bid.raw;
            FHE.allowThis(bid.allocation);
            FHE.allow(bid.allocation, bidders[i]);
            FHE.allow(bid.allocation, address(auditorContext));
            agg = FHE.add(agg, bid.allocation);
        }
        aggregate = agg;
        FHE.allowThis(agg);
        FHE.allow(agg, issuer);
        FHE.allow(agg, address(auditorContext));
        phase = Phase.Allocated;
        emit Allocated();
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
