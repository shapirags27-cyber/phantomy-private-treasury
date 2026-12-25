#!/usr/bin/env bash
# Deploys PhorvaVeil to BNB testnet with the owner wallet (needs about 0.1 tBNB). The key is read hidden and never saved.
read -rsp "Owner private key (hidden): " PRIVATE_KEY; echo
PRIVATE_KEY="$PRIVATE_KEY" node "$(dirname "$0")/deploy-veil.mjs"
unset PRIVATE_KEY
