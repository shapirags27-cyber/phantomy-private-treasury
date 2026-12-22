#!/usr/bin/env bash
# Live testnet proof of the market lifecycle (needs the deployer key as OWNER and any funded key as AGENT).
read -rsp "Owner private key (hidden): " OWNER_KEY; echo
read -rsp "Agent private key (hidden): " AGENT_KEY; echo
OWNER_KEY="$OWNER_KEY" AGENT_KEY="$AGENT_KEY" node "$(dirname "$0")/flow-market.mjs"
unset OWNER_KEY AGENT_KEY
