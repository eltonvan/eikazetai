#!/bin/bash
# Installed on the PC as ~/deploy-worker.sh and bound to the CI deploy key as an ssh forced command
# (authorized_keys: command="/home/eitan/deploy-worker.sh",restrict ssh-ed25519 ...). The key can do nothing else.
# stdin = a tar stream of the repo's worker/ folder. It is unpacked into ~/elton, then the worker is restarted and checked.
set -euo pipefail
cd "$HOME/elton"
tar -x --no-same-owner --no-same-permissions --wildcards -f - 'worker/*'
cd worker
.venv/bin/pip install -q -r requirements.txt -r requirements-voice.txt
systemctl --user restart elton-worker
sleep 30                                   # the unit waits 20 s before starting
systemctl --user is-active elton-worker
.venv/bin/python -m elton_worker --check 2>&1 | grep -v -i deprec
