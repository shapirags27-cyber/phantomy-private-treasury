// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {FHE, euint64, ebool, externalEuint64, externalEbool} from "@fhevm/solidity/lib/FHE.sol";
import {PhorvaLedger} from "./PhorvaLedger.sol";

/// @title PhorvaMarkets
/// @notice News-impact prediction markets with CONFIDENTIAL positions (testnet demo, tUSD has no value).
/// @dev Two participation modes:
///      1. Free forecasting: public YES/NO forecast, no stake, earns on-chain reputation.
///      2. Confidential positions: the SIDE and the AMOUNT of every position are encrypted.
///         Pools stay encrypted until the market closes; then anyone can trigger public decryption of the two
///         pool totals, submit the KMS-signed result, and the resolver posts the outcome.
///
///      Trust assumptions (be explicit in the demo): market creators and the resolver are trusted accounts set
///      by the owner. There is no decentralized oracle in this version.
abstract contract PhorvaMarkets is PhorvaLedger {
    enum Status {
        Open, // accepting forecasts and positions
        Closed, // trading ended, pool decryption requested
        Finalized, // pool totals revealed, waiting for the resolver
        Resolved, // outcome posted, claims open
        Voided // nobody on the winning side or resolver voided: refunds
    }

    struct Market {
        string question;
        string resolutionRule; // exact, measurable rule + data source, e.g. "BTC/USD close on CoinGecko ..."
        string newsSource; // headline or URL that triggered the market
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
    }

    /// @dev Max payout multiplier (1000x). With the per-user stake cap this keeps stake * ratio below 2^64.
    uint64 internal constant MAX_RATIO_BPS = 10_000_000;
    uint64 internal constant BPS = 10_000;

    address public owner;
    address public resolver;
    mapping(address => bool) public isMarketCreator;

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
        isMarketCreator[msg.sender] = true;
    }

    // ---------------------------------------------------------------------
    // Admin
    // ---------------------------------------------------------------------

    function setResolver(address newResolver) external onlyOwner {
        require(newResolver != address(0), "Zero address");
        resolver = newResolver;
    }

    function setMarketCreator(address account, bool allowed) external onlyOwner {
        isMarketCreator[account] = allowed;
    }

    // ---------------------------------------------------------------------
    // Market lifecycle
    // ---------------------------------------------------------------------

    /// @notice Create a market. Intended to be called by an approved creator (a user, or an account that
    ///         relays AI-proposed markets the user has approved).
    function createMarket(
        string calldata question,
        string calldata resolutionRule,
        string calldata newsSource,
        uint64 closeTime,
        uint64 resolveAfter
    ) external returns (uint256 marketId) {
        require(isMarketCreator[msg.sender], "Not a market creator");
        require(bytes(question).length > 0 && bytes(resolutionRule).length > 0, "Empty text");
        require(closeTime > block.timestamp, "Close in the past");
        require(resolveAfter >= closeTime, "Resolve before close");

        marketId = marketCount++;
        Market storage m = _markets[marketId];
        m.question = question;
        m.resolutionRule = resolutionRule;
        m.newsSource = newsSource;
        m.creator = msg.sender;
        m.closeTime = closeTime;
        m.resolveAfter = resolveAfter;
        m.status = Status.Open;

        euint64 zero = FHE.asEuint64(0);
        _yesPool[marketId] = zero;
        _noPool[marketId] = zero;
        FHE.allowThis(zero);

        emit MarketCreated(marketId, msg.sender, question, closeTime);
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

    /// @notice Step 3 (resolver only): post the outcome, per the market's published resolution rule.
    function resolveMarket(uint256 marketId, bool yesWon) external {
        require(msg.sender == resolver, "Not resolver");
        Market storage m = _markets[marketId];
        require(m.status == Status.Finalized, "Not finalized");
        require(block.timestamp >= m.resolveAfter, "Too early");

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

    /// @notice Resolver can void a market that cannot be resolved fairly (ambiguous data, cancelled event). Refunds follow.
    function voidMarket(uint256 marketId) external {
        require(msg.sender == resolver, "Not resolver");
        Market storage m = _markets[marketId];
        require(m.status == Status.Finalized, "Not finalized");
        m.status = Status.Voided;
        emit MarketVoided(marketId);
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

    function _requireOpen(uint256 marketId) internal view returns (Market storage m) {
        require(marketId < marketCount, "No such market");
        m = _markets[marketId];
        require(m.status == Status.Open && block.timestamp < m.closeTime, "Market not open");
    }
}
