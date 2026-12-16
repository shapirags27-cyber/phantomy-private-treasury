// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {FHE, euint64, ebool, externalEuint64} from "@fhevm/solidity/lib/FHE.sol";
import {ZamaMultiChainConfig} from "@fhevm/solidity/config/ZamaConfig.sol";

/// @title PHANTOMY Private Treasury
/// @notice Confidential treasury ledger: an AI agent requests payments, and the contract
///         enforces an encrypted per-payment limit and encrypted balance without decrypting.
/// @dev This version is an encrypted ACCOUNTING ledger. It does not yet move real tokens;
///      a production version would wrap a confidential token (e.g. ERC-7984).
contract PhantomyTreasury is ZamaMultiChainConfig {
    error NotOwner();
    error NotAgent();
    error ZeroAddress();

    address public immutable owner;
    address public agent;

    euint64 private _treasuryBalance;
    euint64 private _paymentLimit;
    mapping(address => euint64) private _recipientBalances;
    mapping(uint256 => ebool) private _approved;
    uint256 public requestCount;

    event AgentSet(address indexed agent);
    event Deposited(address indexed from);
    event LimitSet();
    /// @dev Amount, limit and outcome are intentionally NOT in the event.
    event PaymentRequested(uint256 indexed requestId, address indexed recipient);

    modifier onlyOwner() {
        if (msg.sender != owner) revert NotOwner();
        _;
    }

    modifier onlyAgent() {
        if (msg.sender != agent) revert NotAgent();
        _;
    }

    constructor(address agent_) {
        if (agent_ == address(0)) revert ZeroAddress();
        owner = msg.sender;
        agent = agent_;
        emit AgentSet(agent_);
    }

    function setAgent(address newAgent) external onlyOwner {
        if (newAgent == address(0)) revert ZeroAddress();
        agent = newAgent;
        emit AgentSet(newAgent);
    }

    /// @notice Owner credits the treasury ledger with an encrypted amount.
    function deposit(externalEuint64 amount, bytes calldata proof) external onlyOwner {
        euint64 value = FHE.fromExternal(amount, proof);
        _treasuryBalance = FHE.add(_treasuryBalance, value);
        FHE.allowThis(_treasuryBalance);
        FHE.allow(_treasuryBalance, owner);
        emit Deposited(msg.sender);
    }

    /// @notice Owner sets the encrypted maximum amount for a single agent payment.
    function setPaymentLimit(externalEuint64 limit, bytes calldata proof) external onlyOwner {
        _paymentLimit = FHE.fromExternal(limit, proof);
        FHE.allowThis(_paymentLimit);
        FHE.allow(_paymentLimit, owner);
        emit LimitSet();
    }

    /// @notice Agent requests an encrypted payment. If the amount exceeds the encrypted limit
    ///         or the encrypted balance, zero is transferred instead (no revert, no leak).
    function requestPayment(
        address recipient,
        externalEuint64 amount,
        bytes calldata proof
    ) external onlyAgent returns (uint256 requestId) {
        if (recipient == address(0)) revert ZeroAddress();
        euint64 requested = FHE.fromExternal(amount, proof);

        ebool withinLimit = FHE.le(requested, _paymentLimit);
        ebool hasFunds = FHE.le(requested, _treasuryBalance);
        ebool ok = FHE.and(withinLimit, hasFunds);

        euint64 paid = FHE.select(ok, requested, FHE.asEuint64(0));

        _treasuryBalance = FHE.sub(_treasuryBalance, paid);
        _recipientBalances[recipient] = FHE.add(_recipientBalances[recipient], paid);

        requestId = ++requestCount;
        _approved[requestId] = ok;

        FHE.allowThis(_treasuryBalance);
        FHE.allow(_treasuryBalance, owner);
        FHE.allowThis(_recipientBalances[recipient]);
        FHE.allow(_recipientBalances[recipient], recipient);
        FHE.allowThis(ok);
        FHE.allow(ok, owner);
        FHE.allow(ok, agent);

        emit PaymentRequested(requestId, recipient);
    }

    function treasuryBalance() external view returns (euint64) {
        return _treasuryBalance;
    }

    function paymentLimit() external view returns (euint64) {
        return _paymentLimit;
    }

    function balanceOf(address account) external view returns (euint64) {
        return _recipientBalances[account];
    }

    function wasApproved(uint256 requestId) external view returns (ebool) {
        return _approved[requestId];
    }
}