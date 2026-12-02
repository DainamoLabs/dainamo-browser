#!/usr/bin/env bash
# Prepares a throwaway Ubuntu 24.04 CI runner so Chromium's sandbox works for the given
# Electron binaries, the way a user's Ubuntu machine does for the installed deb (D-090).
#
#   .github/scripts/linux-sandbox-host.sh <binary>...
#
# 1. Turns on (or keeps on) Ubuntu's default restriction of unprivileged user namespaces
#    (kernel.apparmor_restrict_unprivileged_userns=1) and checks it holds, so CI runs under
#    the same rule as a default Ubuntu 23.10+ desktop whatever the runner image chose.
# 2. Installs an AppArmor profile per binary that allows it to create user namespaces, the
#    same kind of profile the deb's post-install script installs for
#    "/opt/Dainamo Browser/dainamo-browser". Chromium then uses its namespace sandbox.
#
# Host configuration only. Never pass --no-sandbox, never set ELECTRON_DISABLE_SANDBOX and
# never relax the sysctl: the app's own sandbox stays on everywhere.
set -euo pipefail

sudo sysctl -w kernel.apparmor_restrict_unprivileged_userns=1
# Unconfined programs may no longer map themselves to root in a new user namespace.
if unshare -Ur true 2>/dev/null; then
  echo "unprivileged user namespaces are not restricted on this host" >&2
  exit 1
fi

index=0
for binary in "$@"; do
  index=$((index + 1))
  name="dainamo-ci-${index}"
  sudo tee "/etc/apparmor.d/${name}" >/dev/null <<EOF
abi <abi/4.0>,
include <tunables/global>

profile ${name} "${binary}" flags=(unconfined) {
  userns,
  include if exists <local/${name}>
}
EOF
  sudo apparmor_parser -r "/etc/apparmor.d/${name}"
  echo "AppArmor profile ${name}: user namespaces allowed for ${binary}"
done
