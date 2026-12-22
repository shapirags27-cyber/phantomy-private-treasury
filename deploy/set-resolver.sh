#!/usr/bin/env bash
# Owner appoints the keeper address as the contract's resolver. Usage: bash deploy/set-resolver.sh 0xKEEPER_ADDRESS
set -e
[ -z "$1" ] && { echo "Usage: bash deploy/set-resolver.sh 0xKEEPER_ADDRESS"; exit 1; }
read -rsp "Owner private key (hidden): " OWNER_KEY; echo
OWNER_KEY="$OWNER_KEY" KEEPER_ADDR="$1" node "$(dirname "$0")/set-resolver.mjs"
unset OWNER_KEY
