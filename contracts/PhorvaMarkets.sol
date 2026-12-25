// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {FHE, euint64, ebool, externalEuint64, externalEbool} from "@fhevm/solidity/lib/FHE.sol";
import {PhorvaLedger} from "./PhorvaLedger.sol";

/// @title PhorvaMarkets
/// @notice News-impact prediction markets with CONFIDENTIAL positions (public testnet beta, tUSD has no value).
/// @dev Two participation modes:
///      1. Free forecasting: public YES/NO forecast, no stake, earns on-chain reputation.
///      2. Confidential positions: the SIDE and the AMOUNT of every position are encrypted.
///         Pools stay encrypted until trading closes; then anyone can trigger public decryption of the two
///         pool totals and submit the KMS-signed result.
///
///      Production-beta rules:
///      - Anyone can create a market by locking a refundable tBNB bond (BOND). The bond is returned when the market
///        resolves or is voided through no fault of the creator. The owner can slash it for spam / unresolvable markets.
///      - Trading closes at `closeTime`; the measurement happens at `resolveAfter` (strictly later, by MIN_GAP), so
///        nobody trades after the answer is visible.
///      - Markets with an `asset` are machine-resolvable by kind:
///          0 THRESHOLD: YES iff price(asset) at `resolveAfter` is >= `targetPrice` (or < when `yesIfBelow`)
///          1 RELATIVE:  YES iff asset's return since creation beats asset2's return (price/baseline)
///          2 MOVE:      YES iff |price/baseline - 1| >= `targetPrice` basis points, in either direction
///        An automated keeper (the `resolver` account) proposes the result with its evidence; anyone can dispute during
///        the dispute window (by posting a bond); the owner arbitrates disputes.
///      - If nobody resolves within STALE_AFTER of `resolveAfter`, anyone can void the market and everyone is refunded.
///
///      Trust assumptions (state them in the demo): the resolver/keeper proposes outcomes from public data; the owner
///      arbitrates disputes. There is no decentralized oracle. Unaudited. tUSD is a testnet unit with no value.
abstract contract PhorvaMarkets is PhorvaLedger {
    enum Status {
        Open, // accepting forecasts and positions
        Closed, // trading ended, pool decryption requested
        Finalized, // pool totals revealed, waiting for a proposed result
        Proposed, // result proposed, dispute window running
        Disputed, // someone disputed, waiting for the owner
        Resolved, // outcome final, claims open
        Voided // refunds
    }

    struct NewMarket {
        string question;
        string resolutionRule; // human-readable exact rule + data source
        string newsSource; // headline or URL that triggered the market
        string asset; // price-feed symbol, e.g. "BTC"; empty = text-only market (resolved by resolver + owner)
        string asset2; // second asset, only for kind RELATIVE
        uint8 kind; // 0 THRESHOLD, 1 RELATIVE, 2 MOVE (see below)
        uint64 baselinePrice; // asset price (1e8 scale) when created
        uint64 baselinePrice2; // second asset price when created (RELATIVE only)
        uint64 targetPrice; // THRESHOLD: price (1e8). MOVE: minimum absolute move in basis points. RELATIVE: unused (0)
        bool yesIfBelow; // false: YES iff price >= target at resolveAfter; true: YES iff price < target
        uint64 closeTime; // trading ends
        uint64 resolveAfter; // measurement time
    }

    struct Market {
        string question;
        string resolutionRule;
        string newsSource;
        string asset;
        string asset2;
        uint8 kind;
        uint64 baselinePrice;
        uint64 baselinePrice2;
        uint64 targetPrice;
        bool yesIfBelow;
        address creator;
        uint64 closeTime;
        uint64 resolveAfter;
        Status status;
        bool yesWon;
        uint64 yesPoolClear; // only set after finalize
        uint64 noPoolClear; // only set after finalize
        uint64 payoutRatioBps; // winnings multiplier in basis points (10_000 = 1x)
        uint32 forecastYes;
        uint32 forecastNo;
        bool proposedYes;
        uint64 proposedAt;
        address disputer;
        bool bondSlashed;
        bool bondReleased;
    }

    /// @dev Max payout multiplier (1000x). With the per-user stake cap this keeps stake * ratio below 2^64.
    uint64 internal constant MAX_RATIO_BPS = 10_000_000;
    uint64 internal constant BPS = 10_000;

    uint256 public constant BOND = 0.005 ether; // tBNB, refundable creator bond and dispute bond
    uint64 public constant MIN_GAP = 10 minutes; // minimum time between trading close and measurement
    uint64 public constant STALE_AFTER = 7 days; // unresolved this long after measurement => anyone can void
    uint256 public constant MAX_QUESTION = 280;
    uint256 public constant MAX_TEXT = 700;

    address public owner;
    address public resolver;
    uint64 public disputeWindow = 30 minutes;

    /// @notice Pull-payment balances (bond refunds, forfeited bonds) in tBNB.
    mapping(address => uint256) public pendingWithdrawals;

    uint256 public marketCount;
    mapping(uint256 => Market) private _markets;

    // Encrypted market state
    mapping(uint256 => euint64) private _yesPool;
    mapping(uint256 => euint64) private _noPool;
    mapping(uint256 => mapping(address => euint64)) private _yesStake;
    mapping(uint256 => mapping(address => euint64)) private _noStake;
    mapping(uint256 => mapping(address => euint64)) private _userTotal;
    mapping(uint256 => mapping(address => bool)) public hasClaimed;

    // Free forecasting + reputation
    mapping(uint256 => mapping(address => uint8)) public forecastOf; // 0 none, 1 yes, 2 no
    mapping(uint256 => mapping(address => bool)) public forecastSettled;
    mapping(address => uint32) public reputationCorrect;
    mapping(address => uint32) public reputationTotal;

    event MarketCreated(uint256 indexed marketId, address indexed creator, string question, uint64 closeTime);
    event ResultProposed(uint256 indexed marketId, bool yesWon, string evidence);
    event ResultDisputed(uint256 indexed marketId, address indexed disputer);
    event BondSlashed(uint256 indexed marketId);
    event Withdrawn(address indexed account, uint256 amount);
    event Forecast(uint256 indexed marketId, address indexed user, bool yes);
    event PositionPlaced(uint256 indexed marketId, address indexed user); // side + amount are NOT in the event
    event MarketClosed(uint256 indexed marketId);
    event MarketFinalized(uint256 indexed marketId, uint64 yesPool, uint64 noPool);
    event MarketResolved(uint256 indexed marketId, bool yesWon, uint64 payoutRatioBps);
    event MarketVoided(uint256 indexed marketId);
    event Claimed(uint256 indexed marketId, address indexed user);

    modifier onlyOwner() {
        require(msg.sender == owner, "Not owner");
        _;
    }

    constructor() {
        owner = msg.sender;
        resolver = msg.sender;
    }

    // ---------------------------------------------------------------------
    // Admin
    // ---------------------------------------------------------------------

    /// @notice Set the keeper account that proposes results. It should hold gas money only, never user funds.
    function setResolver(address newResolver) external onlyOwner {
        require(newResolver != address(0), "Zero address");
        resolver = newResolver;
    }

    function setDisputeWindow(uint64 seconds_) external onlyOwner {
        require(seconds_ >= 5 minutes && seconds_ <= 2 days, "Bad window");
        disputeWindow = seconds_;
    }

    function transferOwnership(address newOwner) external onlyOwner {
        require(newOwner != address(0), "Zero address");
        owner = newOwner;
    }

    // ---------------------------------------------------------------------
    // Market lifecycle
    // ---------------------------------------------------------------------

    /// @notice Create a market. Open to everyone; locks a refundable BOND (tBNB).
    function createMarket(NewMarket calldata p) external payable returns (uint256 marketId) {
        require(msg.value == BOND, "Send the exact bond");
        require(bytes(p.question).length > 0 && bytes(p.question).length <= MAX_QUESTION, "Bad question");
        require(bytes(p.resolutionRule).length > 0 && bytes(p.resolutionRule).length <= MAX_TEXT, "Bad rule");
        require(bytes(p.newsSource).length <= MAX_TEXT && bytes(p.asset).length <= 16, "Text too long");
        require(p.closeTime > block.timestamp, "Close in the past");
        require(p.resolveAfter >= p.closeTime + MIN_GAP, "Measure too soon after close");
        require(bytes(p.asset2).length <= 16, "Text too long");
        if (bytes(p.asset).length == 0) {
            require(p.kind == 0, "Text-only market");
        } else if (p.kind == 0) {
            require(p.targetPrice > 0, "Target price required");
        } else if (p.kind == 1) {
            require(bytes(p.asset2).length > 0 && p.baselinePrice > 0 && p.baselinePrice2 > 0, "Relative needs two baselines");
            require(keccak256(bytes(p.asset)) != keccak256(bytes(p.asset2)), "Same asset");
        } else if (p.kind == 2) {
            require(p.baselinePrice > 0 && p.targetPrice >= 1 && p.targetPrice <= 10_000, "Move needs baseline and bps");
        } else {
            revert("Unknown kind");
        }

        marketId = marketCount++;
        Market storage m = _markets[marketId];
        m.question = p.question;
        m.resolutionRule = p.resolutionRule;
        m.newsSource = p.newsSource;
        m.asset = p.asset;
        m.asset2 = p.asset2;
        m.kind = p.kind;
        m.baselinePrice2 = p.baselinePrice2;
        m.baselinePrice = p.baselinePrice;
        m.targetPrice = p.targetPrice;
        m.yesIfBelow = p.yesIfBelow;
        m.creator = msg.sender;
        m.closeTime = p.closeTime;
        m.resolveAfter = p.resolveAfter;
        m.status = Status.Open;

        euint64 zero = FHE.asEuint64(0);
        _yesPool[marketId] = zero;
        _noPool[marketId] = zero;
        FHE.allowThis(zero);

        emit MarketCreated(marketId, msg.sender, p.question, p.closeTime);
    }

    function getMarket(uint256 marketId) external view returns (Market memory) {
        require(marketId < marketCount, "No such market");
        return _markets[marketId];
    }

    // ---------------------------------------------------------------------
    // Mode 1: free forecasting
    // ---------------------------------------------------------------------

    function forecast(uint256 marketId, bool yes) external {
        Market storage m = _requireOpen(marketId);
        require(forecastOf[marketId][msg.sender] == 0, "Already forecast");
        forecastOf[marketId][msg.sender] = yes ? 1 : 2;
        if (yes) m.forecastYes++;
        else m.forecastNo++;
        emit Forecast(marketId, msg.sender, yes);
    }

    /// @notice After resolution, update the caller's public forecasting reputation (once per market).
    function settleForecast(uint256 marketId) external {
        Market storage m = _markets[marketId];
        require(m.status == Status.Resolved, "Not resolved");
        uint8 f = forecastOf[marketId][msg.sender];
        require(f != 0, "No forecast");
        require(!forecastSettled[marketId][msg.sender], "Already settled");
        forecastSettled[marketId][msg.sender] = true;
        reputationTotal[msg.sender]++;
        if ((f == 1) == m.yesWon) reputationCorrect[msg.sender]++;
    }

    // ---------------------------------------------------------------------
    // Mode 2: confidential positions
    // ---------------------------------------------------------------------

    /// @notice Place a position. BOTH the side (YES/NO) and the amount are encrypted.
    /// @dev A user's total stake per market is capped at MAX_AMOUNT. If the balance does not cover the stake or
    ///      the cap would be exceeded, the position silently becomes 0 (no revert, so nothing leaks).
    function placePosition(
        uint256 marketId,
        externalEbool encIsYes,
        externalEuint64 encAmount,
        bytes calldata inputProof
    ) external {
        _requireOpen(marketId);

        ebool isYes = FHE.fromExternal(encIsYes, inputProof);
        euint64 requested = _clamp(FHE.fromExternal(encAmount, inputProof));

        ebool withinCap = FHE.le(FHE.add(_userTotal[marketId][msg.sender], requested), MAX_AMOUNT);
        euint64 stake = _debitIf(msg.sender, requested, withinCap);
        _applyStake(marketId, msg.sender, isYes, stake);

        emit PositionPlaced(marketId, msg.sender);
    }

    /// @notice Encrypted YES / NO / total stake handles for a user. Only that user can decrypt them.
    function positionOf(
        uint256 marketId,
        address user
    ) external view returns (euint64 yesStake, euint64 noStake, euint64 totalStake) {
        return (_yesStake[marketId][user], _noStake[marketId][user], _userTotal[marketId][user]);
    }

    /// @notice Step 1 after the close time (anyone can call): stop trading and mark both pool totals publicly decryptable.
    function closeMarket(uint256 marketId) external {
        Market storage m = _markets[marketId];
        require(marketId < marketCount, "No such market");
        require(m.status == Status.Open, "Not open");
        require(block.timestamp >= m.closeTime, "Too early");
        m.status = Status.Closed;
        FHE.makePubliclyDecryptable(_yesPool[marketId]);
        FHE.makePubliclyDecryptable(_noPool[marketId]);
        emit MarketClosed(marketId);
    }

    /// @notice Handles an off-chain client must publicly decrypt after closeMarket.
    function poolHandles(uint256 marketId) external view returns (euint64 yesPool, euint64 noPool) {
        return (_yesPool[marketId], _noPool[marketId]);
    }

    /// @notice Step 2 (anyone): submit the KMS-signed clear pool totals. Order of handles: [yesPool, noPool].
    function finalizeMarket(
        uint256 marketId,
        uint64 yesPoolClear,
        uint64 noPoolClear,
        bytes calldata decryptionProof
    ) external {
        Market storage m = _markets[marketId];
        require(m.status == Status.Closed, "Not closed");

        bytes32[] memory handles = new bytes32[](2);
        handles[0] = FHE.toBytes32(_yesPool[marketId]);
        handles[1] = FHE.toBytes32(_noPool[marketId]);
        FHE.checkSignatures(handles, abi.encode(yesPoolClear, noPoolClear), decryptionProof);

        m.yesPoolClear = yesPoolClear;
        m.noPoolClear = noPoolClear;
        m.status = Status.Finalized;
        emit MarketFinalized(marketId, yesPoolClear, noPoolClear);
    }

    /// @notice Step 3 (resolver/keeper only): propose the outcome after the measurement time, with public evidence.
    function proposeResult(uint256 marketId, bool yesWon, string calldata evidence) external {
        require(msg.sender == resolver, "Not resolver");
        Market storage m = _markets[marketId];
        require(m.status == Status.Finalized, "Not finalized");
        require(block.timestamp >= m.resolveAfter, "Too early");
        require(bytes(evidence).length <= MAX_TEXT, "Evidence too long");
        m.proposedYes = yesWon;
        m.proposedAt = uint64(block.timestamp);
        m.status = Status.Proposed;
        emit ResultProposed(marketId, yesWon, evidence);
    }

    /// @notice Anyone can dispute a proposed result during the dispute window by locking a bond (tBNB).
    function dispute(uint256 marketId) external payable {
        require(msg.value == BOND, "Send the exact bond");
        Market storage m = _markets[marketId];
        require(m.status == Status.Proposed, "Not proposed");
        require(block.timestamp < m.proposedAt + disputeWindow, "Window closed");
        m.disputer = msg.sender;
        m.status = Status.Disputed;
        emit ResultDisputed(marketId, msg.sender);
    }

    /// @notice Step 4 (anyone): accept an undisputed result once the dispute window has passed.
    function finalizeResult(uint256 marketId) external {
        Market storage m = _markets[marketId];
        require(m.status == Status.Proposed, "Not proposed");
        require(block.timestamp >= m.proposedAt + disputeWindow, "Dispute window open");
        _settle(marketId, m, m.proposedYes);
    }

    /// @notice Owner decides a disputed market. The disputer's bond is returned if the outcome differs from the
    ///         proposal (or the market is voided); otherwise it is forfeited to the owner.
    function arbitrate(uint256 marketId, bool yesWon, bool voidIt) external onlyOwner {
        Market storage m = _markets[marketId];
        require(m.status == Status.Disputed, "Not disputed");
        bool disputerRight = voidIt || yesWon != m.proposedYes;
        pendingWithdrawals[disputerRight ? m.disputer : owner] += BOND;
        if (voidIt) {
            m.status = Status.Voided;
            emit MarketVoided(marketId);
        } else {
            _settle(marketId, m, yesWon);
        }
    }

    /// @notice Owner can void a market that cannot be resolved fairly, optionally slashing the creator's bond
    ///         (spam, ambiguous or abusive market). Refunds follow.
    function voidMarket(uint256 marketId, bool slashBond) external onlyOwner {
        Market storage m = _markets[marketId];
        require(
            m.status == Status.Open ||
                m.status == Status.Closed ||
                m.status == Status.Finalized ||
                m.status == Status.Proposed,
            "Cannot void"
        );
        require(m.status != Status.Open || slashBond, "Open markets: slash only");
        m.status = Status.Voided;
        if (slashBond) {
            m.bondSlashed = true;
            emit BondSlashed(marketId);
        }
        emit MarketVoided(marketId);
    }

    /// @notice Safety net: if no result was settled STALE_AFTER past the measurement time, anyone can void the
    ///         market so nobody's stake is stuck. Everyone is refunded and the creator gets the bond back.
    function voidStale(uint256 marketId) external {
        Market storage m = _markets[marketId];
        require(marketId < marketCount, "No such market");
        require(
            m.status == Status.Open ||
                m.status == Status.Closed ||
                m.status == Status.Finalized ||
                m.status == Status.Proposed ||
                m.status == Status.Disputed,
            "Not pending"
        );
        require(block.timestamp >= m.resolveAfter + STALE_AFTER, "Not stale yet");
        if (m.status == Status.Disputed) pendingWithdrawals[m.disputer] += BOND; // disputer was not at fault
        m.status = Status.Voided;
        emit MarketVoided(marketId);
    }

    /// @notice Creator's bond goes back once the market is resolved or voided (unless slashed).
    function releaseBond(uint256 marketId) external {
        Market storage m = _markets[marketId];
        require(marketId < marketCount, "No such market");
        require(m.status == Status.Resolved || m.status == Status.Voided, "Not settled");
        require(!m.bondReleased, "Already released");
        m.bondReleased = true;
        pendingWithdrawals[m.bondSlashed ? owner : m.creator] += BOND;
    }

    /// @notice Pull any tBNB owed to you (bond refunds, forfeited bonds).
    function withdraw() external {
        uint256 amount = pendingWithdrawals[msg.sender];
        require(amount > 0, "Nothing to withdraw");
        pendingWithdrawals[msg.sender] = 0;
        (bool ok, ) = msg.sender.call{value: amount}("");
        require(ok, "Transfer failed");
        emit Withdrawn(msg.sender, amount);
    }

    /// @notice Claim winnings (or a refund if voided) into your confidential balance. The payout stays encrypted.
    function claim(uint256 marketId) external {
        Market storage m = _markets[marketId];
        require(m.status == Status.Resolved || m.status == Status.Voided, "Not claimable");
        require(!hasClaimed[marketId][msg.sender], "Already claimed");
        hasClaimed[marketId][msg.sender] = true;

        euint64 payout;
        if (m.status == Status.Voided) {
            payout = _userTotal[marketId][msg.sender];
        } else {
            euint64 winningStake = m.yesWon ? _yesStake[marketId][msg.sender] : _noStake[marketId][msg.sender];
            payout = FHE.div(FHE.mul(winningStake, m.payoutRatioBps), BPS);
        }
        _credit(msg.sender, payout);
        emit Claimed(marketId, msg.sender);
    }

    // ---------------------------------------------------------------------
    // Internal
    // ---------------------------------------------------------------------

    /// @dev Add an (already debited) encrypted stake to the user's side and to the encrypted pools.
    function _applyStake(uint256 marketId, address user, ebool isYes, euint64 stake) private {
        euint64 zero = FHE.asEuint64(0);
        euint64 yesAdd = FHE.select(isYes, stake, zero);
        euint64 noAdd = FHE.select(isYes, zero, stake);

        euint64 newYes = FHE.add(_yesStake[marketId][user], yesAdd);
        euint64 newNo = FHE.add(_noStake[marketId][user], noAdd);
        euint64 newTotal = FHE.add(_userTotal[marketId][user], stake);
        _yesStake[marketId][user] = newYes;
        _noStake[marketId][user] = newNo;
        _userTotal[marketId][user] = newTotal;
        FHE.allowThis(newYes);
        FHE.allowThis(newNo);
        FHE.allowThis(newTotal);
        FHE.allow(newYes, user); // only the position owner can ever decrypt their own stakes
        FHE.allow(newNo, user);
        FHE.allow(newTotal, user);

        euint64 newYesPool = FHE.add(_yesPool[marketId], yesAdd);
        euint64 newNoPool = FHE.add(_noPool[marketId], noAdd);
        _yesPool[marketId] = newYesPool;
        _noPool[marketId] = newNoPool;
        FHE.allowThis(newYesPool);
        FHE.allowThis(newNoPool);
    }

    function _settle(uint256 marketId, Market storage m, bool yesWon) private {
        uint64 winPool = yesWon ? m.yesPoolClear : m.noPoolClear;
        if (winPool == 0) {
            // Nobody backed the winning side: refund everyone instead of stranding the pool.
            m.status = Status.Voided;
            emit MarketVoided(marketId);
            return;
        }
        uint256 totalPool = uint256(m.yesPoolClear) + uint256(m.noPoolClear);
        uint256 ratio = (totalPool * BPS) / winPool;
        if (ratio > MAX_RATIO_BPS) ratio = MAX_RATIO_BPS;
        m.yesWon = yesWon;
        m.payoutRatioBps = uint64(ratio);
        m.status = Status.Resolved;
        emit MarketResolved(marketId, yesWon, uint64(ratio));
    }

    function _requireOpen(uint256 marketId) internal view returns (Market storage m) {
        require(marketId < marketCount, "No such market");
        m = _markets[marketId];
        require(m.status == Status.Open && block.timestamp < m.closeTime, "Market not open");
    }
}
