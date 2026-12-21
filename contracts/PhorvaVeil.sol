// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {PhorvaLedger} from "./PhorvaLedger.sol";
import {PhorvaMultiSend} from "./PhorvaMultiSend.sol";
import {PhorvaMarkets} from "./PhorvaMarkets.sol";
import {PhorvaAgent} from "./PhorvaAgent.sol";

/// @title PhorvaVeil
/// @notice Phorva Veil: one confidential ledger shared by a wallet, multi-send, bounded AI-agent payments
///         (the former PHANTOMY treasury idea) and confidential news-impact markets.
///         Built on the Zama FHEVM for the BNB Privacy Hackathon (testnet demo, tUSD has no value).
/// @dev Two ways for an AI agent to act, both without ever holding a user's keys:
///      1. Manual: the agent prepares payloads; the user's wallet encrypts and signs each transaction.
///      2. Delegated: the user appoints an agent with encrypted limits (PhorvaAgent); the agent can only pay
///         inside those limits and can do nothing else.
contract PhorvaVeil is PhorvaMultiSend, PhorvaMarkets, PhorvaAgent {}
