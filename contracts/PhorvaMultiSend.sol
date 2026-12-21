// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {FHE, euint64, ebool, externalEuint64} from "@fhevm/solidity/lib/FHE.sol";
import {PhorvaLedger} from "./PhorvaLedger.sol";

/// @title PhorvaMultiSend
/// @notice One transaction pays up to MAX_RECIPIENTS recipients, each with a different ENCRYPTED amount.
/// @dev Atomic and all-or-nothing: the encrypted batch total is checked once against the sender's balance.
///      If it is not covered, every recipient receives 0 and the sender is not debited.
///      Public on-chain: sender, recipient addresses, batch size. Encrypted: every amount and the total.
abstract contract PhorvaMultiSend is PhorvaLedger {
    uint256 public constant MAX_RECIPIENTS = 20;

    uint256 public batchCount;
    mapping(uint256 => ebool) private _batchSucceeded;
    mapping(uint256 => address) public batchSender;

    event MultiSent(uint256 indexed batchId, address indexed sender, uint256 recipientCount);
    event BatchPayment(uint256 indexed batchId, uint256 indexed index, address indexed recipient);

    /// @param recipients Public recipient addresses.
    /// @param encAmounts Encrypted amounts, one per recipient, all encrypted in a single input and sharing `inputProof`.
    function multiSend(
        address[] calldata recipients,
        externalEuint64[] calldata encAmounts,
        bytes calldata inputProof
    ) external returns (uint256 batchId) {
        uint256 n = recipients.length;
        require(n > 0 && n <= MAX_RECIPIENTS, "Bad recipient count");
        require(n == encAmounts.length, "Length mismatch");

        euint64[] memory amounts = new euint64[](n);
        euint64 total = FHE.asEuint64(0);
        for (uint256 i = 0; i < n; i++) {
            require(recipients[i] != address(0), "Zero address");
            // Clamp each amount so the sum of <= 20 amounts can never overflow uint64.
            amounts[i] = _clamp(FHE.fromExternal(encAmounts[i], inputProof));
            total = FHE.add(total, amounts[i]);
        }

        // Single balance check on the total => all-or-nothing batch.
        euint64 movedTotal = _debitUpTo(msg.sender, total);
        ebool succeeded = FHE.eq(movedTotal, total);

        for (uint256 i = 0; i < n; i++) {
            euint64 payout = FHE.select(succeeded, amounts[i], FHE.asEuint64(0));
            _credit(recipients[i], payout);
            emit BatchPayment(batchCount, i, recipients[i]);
        }

        batchId = batchCount++;
        batchSender[batchId] = msg.sender;
        _batchSucceeded[batchId] = succeeded;
        FHE.allowThis(succeeded);
        FHE.allow(succeeded, msg.sender);
        emit MultiSent(batchId, msg.sender, n);
    }

    /// @notice Encrypted success flag for a batch. Only the sender can decrypt it.
    function batchSucceeded(uint256 batchId) external view returns (ebool) {
        return _batchSucceeded[batchId];
    }
}
