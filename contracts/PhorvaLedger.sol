// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {FHE, euint64, ebool, externalEuint64} from "@fhevm/solidity/lib/FHE.sol";
import {ZamaMultiChainConfig} from "@fhevm/solidity/config/ZamaConfig.sol";

/// @title PhorvaLedger
/// @notice Encrypted balance ledger shared by every Phorva Veil module (wallet, multi-send, markets).
/// @dev Units are "tUSD", a TESTNET-ONLY demo unit with 6 decimals and no monetary value.
///      Balances are Zama FHE ciphertexts. Only the balance owner can decrypt their own balance.
///      Failed operations (insufficient balance) silently move 0 instead of reverting, because a
///      revert would leak whether the encrypted condition was true.
abstract contract PhorvaLedger is ZamaMultiChainConfig {
    /// @notice 1 tUSD = 1e6 base units.
    uint64 public constant FAUCET_AMOUNT = 1_000 * 1e6;
    uint64 public constant FAUCET_COOLDOWN = 1 days;

    /// @dev Hard cap on any single encrypted amount (1,000,000 tUSD). Bounds all sums so uint64 can never overflow.
    uint64 internal constant MAX_AMOUNT = 1_000_000 * 1e6;

    mapping(address => euint64) private _balances;
    mapping(address => uint256) public lastFaucetClaim;

    event FaucetClaimed(address indexed account);
    event ConfidentialTransfer(address indexed from, address indexed to);

    /// @notice Testnet faucet: credits a fixed plaintext amount (public by nature) to the caller.
    function claimTestFunds() external {
        require(block.timestamp >= lastFaucetClaim[msg.sender] + FAUCET_COOLDOWN, "Faucet cooldown");
        lastFaucetClaim[msg.sender] = block.timestamp;
        _credit(msg.sender, FHE.asEuint64(FAUCET_AMOUNT));
        emit FaucetClaimed(msg.sender);
    }

    /// @notice Encrypted balance handle. Decrypt off-chain with the Zama relayer SDK as the owner.
    function confidentialBalanceOf(address account) external view returns (euint64) {
        return _balances[account];
    }

    /// @notice Confidential transfer. Amount is encrypted; if the sender can't cover it, 0 moves.
    function confidentialTransfer(address to, externalEuint64 encAmount, bytes calldata inputProof) external {
        require(to != address(0), "Zero address");
        euint64 amount = _clamp(FHE.fromExternal(encAmount, inputProof));
        euint64 moved = _debitUpTo(msg.sender, amount);
        _credit(to, moved);
        emit ConfidentialTransfer(msg.sender, to);
    }

    // ---------------------------------------------------------------------
    // Internal accounting helpers
    // ---------------------------------------------------------------------

    /// @dev Clamp an encrypted amount into [0, MAX_AMOUNT]; anything larger becomes 0.
    function _clamp(euint64 amount) internal returns (euint64) {
        ebool inRange = FHE.le(amount, MAX_AMOUNT);
        return FHE.select(inRange, amount, FHE.asEuint64(0));
    }

    function _credit(address to, euint64 amount) internal {
        euint64 newBalance = FHE.add(_balances[to], amount);
        _balances[to] = newBalance;
        FHE.allowThis(newBalance);
        FHE.allow(newBalance, to);
    }

    /// @dev Debits `amount` from `from` if the balance covers it, otherwise debits 0. Returns the amount actually moved.
    function _debitUpTo(address from, euint64 amount) internal returns (euint64 moved) {
        euint64 balance = _balances[from];
        ebool covered = FHE.le(amount, balance);
        moved = FHE.select(covered, amount, FHE.asEuint64(0));
        euint64 newBalance = FHE.sub(balance, moved);
        _balances[from] = newBalance;
        FHE.allowThis(newBalance);
        FHE.allow(newBalance, from);
    }

    /// @dev Like _debitUpTo but also requires an extra encrypted condition (e.g. a per-market stake cap).
    function _debitIf(address from, euint64 amount, ebool extraCondition) internal returns (euint64 moved) {
        euint64 balance = _balances[from];
        ebool covered = FHE.and(FHE.le(amount, balance), extraCondition);
        moved = FHE.select(covered, amount, FHE.asEuint64(0));
        euint64 newBalance = FHE.sub(balance, moved);
        _balances[from] = newBalance;
        FHE.allowThis(newBalance);
        FHE.allow(newBalance, from);
    }

    /// @dev Raw balance read for modules.
    function _balanceOf(address account) internal view returns (euint64) {
        return _balances[account];
    }
}
