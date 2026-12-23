// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {externalEuint64} from "@fhevm/solidity/lib/FHE.sol";
import {SealedCap} from "./SealedCap.sol";

/// @title SealedCapReentrancyProbe — TEST-ONLY adversarial bidder
/// @notice Bids through a contract so its receive() can try to reenter
/// claimRefund()/claim() while a deposit refund is being paid. Used by
/// test/SealedCapEscrow.ts to prove the sale pays each deposit exactly
/// once. Never deployed in the live sale; holds no privileges.
contract SealedCapReentrancyProbe {
    SealedCap public sale;
    uint256 public reentryAttempts;
    uint256 public received;
    // 0 = passive, 1 = reenter claimRefund, 2 = reenter claim(0, "")
    uint8 public mode;

    function setSale(SealedCap sale_, uint8 mode_) external {
        sale = sale_;
        mode = mode_;
    }

    function bid(
        externalEuint64 encPrice,
        bytes calldata proofPrice,
        externalEuint64 encDesired,
        bytes calldata proofDesired
    ) external payable {
        sale.submitBid{value: msg.value}(encPrice, proofPrice, encDesired, proofDesired);
    }

    function requestClaimReveal() external {
        sale.requestClaimReveal();
    }

    function claim(uint64 allocationPlain, bytes calldata signatures) external {
        sale.claim(allocationPlain, signatures);
    }

    function claimRefund() external {
        sale.claimRefund();
    }

    receive() external payable {
        received += msg.value;
        if (mode == 1) {
            reentryAttempts++;
            try sale.claimRefund() {} catch {}
        } else if (mode == 2) {
            reentryAttempts++;
            try sale.claim(0, "") {} catch {}
        }
    }
}
