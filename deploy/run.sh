#!/usr/bin/env bash
read -rsp "Owner private key (hidden): " PRIVATE_KEY; echo
PRIVATE_KEY="$PRIVATE_KEY" AGENT=0x044436e805efee004ba1113a81142d93c48ca5fb node "$(dirname "$0")/deploy.mjs"
unset PRIVATE_KEY
