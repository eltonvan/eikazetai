#!/bin/bash
# One-time setup, run from your Mac:  bash deploy/install-runner.sh
# Installs a GitHub Actions self-hosted runner for THIS repo on mac-server (user service, label eikazetai-home).
# Needs: `gh` logged in as the repo owner, `ssh mac-server` working. The registration token is fetched on the fly
# (valid 1 hour) and never stored. Safe to re-run (--replace).
set -euo pipefail
REPO="eltonvan/eikazetai"
VER="2.339.1"
SHA="54f810059f43463d2caf9d57fec2fc04fab8f57fd207c6d77be57ff7f07ba11f"   # sha256 of actions-runner-linux-x64-$VER.tar.gz as published by GitHub

ssh -o BatchMode=yes mac-server 'cat > ~/runner-setup-eikazetai.sh' <<'EOF'
set -e
read -r TOKEN
VER=$1; SHA=$2; REPO=$3
D=~/actions-runner-eikazetai
mkdir -p "$D" && cd "$D"
rm -f r.tgz
curl -sL -o r.tgz "https://github.com/actions/runner/releases/download/v$VER/actions-runner-linux-x64-$VER.tar.gz"
echo "$SHA  r.tgz" | sha256sum -c -
tar xzf r.tgz && rm r.tgz
./config.sh --unattended --url "https://github.com/$REPO" --token "$TOKEN" --name mac-server-eikazetai --labels eikazetai-home --work _work --replace 2>&1 | tail -6
mkdir -p ~/.config/systemd/user
cat > ~/.config/systemd/user/eikazetai-runner.service <<U
[Unit]
Description=GitHub Actions runner for $REPO (deploys eikazetai only)
After=network-online.target docker.service

[Service]
WorkingDirectory=%h/actions-runner-eikazetai
ExecStart=%h/actions-runner-eikazetai/run.sh
Restart=always
RestartSec=10
KillMode=process

[Install]
WantedBy=default.target
U
systemctl --user daemon-reload
systemctl --user enable --now eikazetai-runner.service
sleep 8
systemctl --user is-active eikazetai-runner
EOF

gh api -X POST "repos/$REPO/actions/runners/registration-token" --jq .token \
  | ssh -o BatchMode=yes mac-server "bash ~/runner-setup-eikazetai.sh $VER $SHA $REPO" 2>&1 | tail -12
ssh mac-server 'rm -f ~/runner-setup-eikazetai.sh'
echo "--- runners registered for $REPO:"
gh api "repos/$REPO/actions/runners" --jq '.runners[] | [.name,.status,(.labels|map(.name)|join(","))] | @tsv'
