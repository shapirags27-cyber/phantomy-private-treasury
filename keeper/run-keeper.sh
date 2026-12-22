#!/usr/bin/env bash
# Run the keeper once from your phone/computer (key is read hidden, never saved).
read -rsp "Keeper private key (hidden): " KEEPER_KEY; echo
KEEPER_KEY="$KEEPER_KEY" node "$(dirname "$0")/keeper.mjs"
unset KEEPER_KEY
