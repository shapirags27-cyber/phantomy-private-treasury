#!/usr/bin/env bash
# Deploys PhorvaVeil to BNB testnet. Use a FRESH wallet funded with tBNB. The key is read hidden and never saved.
read -rsp "Deployer private key (hidden): " PRIVATE_KEY; echo
PRIVATE_KEY="$PRIVATE_KEY" node "$(dirname "$0")/deploy-veil.mjs"
unset PRIVATE_KEY
