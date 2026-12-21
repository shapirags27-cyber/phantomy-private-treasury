#!/usr/bin/env bash
# End-to-end testnet proof: faucet, bounded agent payments (allowed + rejected), confidential multi-send.
read -rsp "Owner private key (hidden): " OWNER_KEY; echo
read -rsp "Agent private key (hidden): " AGENT_KEY; echo
OWNER_KEY="$OWNER_KEY" AGENT_KEY="$AGENT_KEY" node "$(dirname "$0")/flow-veil.mjs"
unset OWNER_KEY AGENT_KEY
