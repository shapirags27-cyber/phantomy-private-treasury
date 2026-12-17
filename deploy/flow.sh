#!/usr/bin/env bash
read -rsp "Owner private key (hidden): " OWNER_KEY; echo
read -rsp "Agent private key (hidden): " AGENT_KEY; echo
OWNER_KEY="$OWNER_KEY" AGENT_KEY="$AGENT_KEY" node "$(dirname "$0")/flow.mjs"
unset OWNER_KEY AGENT_KEY
