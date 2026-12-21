// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {FHE, euint64, ebool, externalEuint64} from "@fhevm/solidity/lib/FHE.sol";
import {PhorvaLedger} from "./PhorvaLedger.sol";

/// @title PhorvaAgent
/// @notice Bounded delegation: "autonomy without blind trust" (the PHANTOMY idea, now per user).
///         A user appoints ONE agent address and sets two ENCRYPTED limits: a per-payment limit and a
///         cumulative budget. The agent can pay from the user's confidential balance, but only inside those
///         limits. The contract checks the limits on ciphertexts; nothing about the amounts, limits or the
///         outcome is revealed on-chain. A request outside the limits pays 0 (no revert, so no leak).
/// @dev Default-deny: until the user sets a policy, both limits are 0 and the agent can pay nothing.
///      The agent can only pay out to recipients. It cannot withdraw to itself unless it names itself as
///      recipient, so choose agent keys and limits accordingly. It cannot touch markets or change policy.
abstract contract PhorvaAgent is PhorvaLedger {
    mapping(address => address) public agentOf; // principal => agent
    mapping(address => euint64) private _limit; // encrypted max per payment
    mapping(address => euint64) private _budget; // encrypted remaining cumulative budget

    uint256 public agentRequestCount;
    mapping(uint256 => ebool) private _agentApproved;
    mapping(uint256 => address) public agentRequestPrincipal;

    event AgentSet(address indexed principal, address indexed agent);
    event AgentRevoked(address indexed principal, address indexed agent);
    event AgentPolicySet(address indexed principal);
    /// @dev Amount, limits and outcome are intentionally NOT in the event.
    event AgentPaid(uint256 indexed requestId, address indexed principal, address indexed agent, address recipient);

    /// @notice Appoint (or replace) your agent. Does not grant any spending power until a policy is set.
    function setAgent(address agent) external {
        require(agent != address(0), "Zero address");
        agentOf[msg.sender] = agent;
        emit AgentSet(msg.sender, agent);
    }

    /// @notice Revoke your agent immediately and zero the policy so a later agent starts from default-deny.
    function revokeAgent() external {
        address agent = agentOf[msg.sender];
        require(agent != address(0), "No agent");
        delete agentOf[msg.sender];
        _setPolicy(msg.sender, FHE.asEuint64(0), FHE.asEuint64(0));
        emit AgentRevoked(msg.sender, agent);
    }

    /// @notice Set your encrypted per-payment limit and cumulative budget (both in tUSD base units, encrypted).
    ///         Both values come from one encrypted input and share `inputProof`.
    function setAgentPolicy(externalEuint64 encLimit, externalEuint64 encBudget, bytes calldata inputProof) external {
        _setPolicy(msg.sender, FHE.fromExternal(encLimit, inputProof), FHE.fromExternal(encBudget, inputProof));
        emit AgentPolicySet(msg.sender);
    }

    /// @notice The agent pays `recipient` from `principal`'s confidential balance, within the principal's policy.
    function agentPay(
        address principal,
        address recipient,
        externalEuint64 encAmount,
        bytes calldata inputProof
    ) external returns (uint256 requestId) {
        require(msg.sender == agentOf[principal], "Not agent");
        require(recipient != address(0), "Zero address");

        euint64 requested = _clamp(FHE.fromExternal(encAmount, inputProof));
        ebool withinPolicy = FHE.and(FHE.le(requested, _limit[principal]), FHE.le(requested, _budget[principal]));

        // _debitIf also checks the principal's balance, so all three conditions are enforced on ciphertexts.
        euint64 moved = _debitIf(principal, requested, withinPolicy);

        euint64 newBudget = FHE.sub(_budget[principal], moved); // moved <= budget by construction
        _budget[principal] = newBudget;
        FHE.allowThis(newBudget);
        FHE.allow(newBudget, principal);

        _credit(recipient, moved);

        ebool ok = FHE.eq(moved, requested);
        requestId = ++agentRequestCount;
        _agentApproved[requestId] = ok;
        agentRequestPrincipal[requestId] = principal;
        FHE.allowThis(ok);
        FHE.allow(ok, principal);
        FHE.allow(ok, msg.sender);

        emit AgentPaid(requestId, principal, msg.sender, recipient);
    }

    /// @notice Encrypted per-payment limit. Only the principal can decrypt it.
    function agentLimitOf(address principal) external view returns (euint64) {
        return _limit[principal];
    }

    /// @notice Encrypted remaining budget. Only the principal can decrypt it.
    function agentBudgetOf(address principal) external view returns (euint64) {
        return _budget[principal];
    }

    /// @notice Encrypted approval outcome of an agent request. The principal and the agent can decrypt it.
    function agentWasApproved(uint256 requestId) external view returns (ebool) {
        return _agentApproved[requestId];
    }

    function _setPolicy(address principal, euint64 limit, euint64 budget) private {
        _limit[principal] = limit;
        _budget[principal] = budget;
        FHE.allowThis(limit);
        FHE.allowThis(budget);
        FHE.allow(limit, principal);
        FHE.allow(budget, principal);
    }
}
