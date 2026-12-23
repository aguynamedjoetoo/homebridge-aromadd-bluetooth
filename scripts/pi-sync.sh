#!/bin/bash
# Pull the latest version of the current branch and install it into Homebridge.
#
#   scripts/pi-sync.sh           update if there is something new
#   scripts/pi-sync.sh --force   reinstall even if nothing changed
#
# For the Homebridge apt package or Raspberry Pi image. Run it as your normal
# user: it asks for sudo where needed. Never sprays by itself.
set -euo pipefail

HB_HOME="${HB_HOME:-/opt/homebridge}"
HB_STORAGE="${HB_STORAGE:-/var/lib/homebridge}"
PLUGIN=homebridge-aromadd-bluetooth

fail() { echo "ERROR: $*" >&2; exit 1; }

# In a function, so bash has read all of it before "git pull" can change this file.
main() {
  cd "$(dirname "${BASH_SOURCE[0]}")/.."
  [ "$(id -u)" -ne 0 ] || fail "run this as your normal user, not with sudo."
  [ -f "$HB_HOME/source.sh" ] || fail "$HB_HOME not found. This script needs the Homebridge apt package or Raspberry Pi image."
  [ -z "$(git status --porcelain --untracked-files=no)" ] || fail "this folder has local changes. Commit or undo them first."

  git pull --ff-only --quiet
  local commit store package service_user user tmp
  commit=$(git rev-parse --short=12 HEAD)
  # Homebridge's package.json points at this file, so it has to stay where it is.
  store="$HB_STORAGE/$PLUGIN-package"
  package="$store/$PLUGIN-$commit.tgz"

  if [ "${1:-}" != "--force" ] && sudo test -f "$package" && sudo test -d "$HB_STORAGE/node_modules/$PLUGIN"; then
    echo "Already up to date ($commit)."
    return
  fi

  service_user=$(systemctl show -p User --value homebridge.service)
  # The service can be set to run as a numeric user ID, so turn that into a name.
  service_user=${service_user:-homebridge}
  user=$(id -nu "$service_user") || fail "the user the homebridge service runs as ($service_user) does not exist."
  if getent group bluetooth > /dev/null && ! id -nG "$user" | grep -qw bluetooth; then
    echo "Allowing the $user user to use Bluetooth..."
    sudo usermod -aG bluetooth "$user"
  fi

  tmp=$(mktemp -d)
  # shellcheck disable=SC2064
  trap "rm -rf '$tmp'" EXIT
  PATH="$HB_HOME/bin:$PATH" npm pack --silent --pack-destination "$tmp" > /dev/null
  sudo mkdir -p "$store"
  sudo cp "$tmp"/*.tgz "$package"
  sudo chown -R "$user" "$store"

  echo "Installing $commit..."
  # shellcheck disable=SC2016
  if ! sudo runuser -u "$user" -- env "HOME=$HB_STORAGE" bash -c \
    '. "$1/source.sh" && cd "$2" && npm install --save "$3"' _ "$HB_HOME" "$HB_STORAGE" "$package"; then
    sudo rm -f "$package"
    fail "the install failed. Homebridge was not restarted."
  fi
  sudo find "$store" -name '*.tgz' ! -name "$(basename "$package")" -delete

  sudo systemctl restart homebridge
  echo "Installed $commit and restarted Homebridge."
}

main "$@"
exit
