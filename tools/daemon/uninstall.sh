#!/bin/sh
# Uninstalls the Yuyu Code daemon that the install script installed for this user, without root.
# Yuyu Code runs it over SSH in `sh -s`, so it works whatever version is installed:
#
#   1. stops and removes the service with the installed `yuyu service uninstall`;
#   2. deletes ~/.local/bin/yuyu, when it links into ~/.local/share/yuyu-code/versions, and that
#      versions folder;
#   3. with --data, deletes the daemon's data and log folders too, as the daemon names them: its
#      sessions, settings and identity.
#
# Agents' own sign-ins, such as ~/.claude, and projects are never touched. A yuyu that the install
# script did not install is left alone, and so is everything else then, as is Kettu's daemon.
set -eu

mark=kettu-uninstall
data=0

say() { printf '%s\n' "$*"; }
fail() {
  printf 'yuyu uninstall: %s\n' "$*" >&2
  exit 1
}
# The daemon trims these variables before it reads them.
trimmed() { printf '%s' "$1" | sed 's/^[[:space:]]*//; s/[[:space:]]*$//'; }
foreign() {
  printf '%s foreign %s\n' "$mark" "$1"
  fail "$1 was not installed by Yuyu Code's install script, so it is left as it is; nothing was removed"
}
# Deletes a folder of Yuyu Code's, never the home folder or one named in a roundabout way.
remove() {
  case $1 in
    '' | / | "$HOME" | "$HOME"/ | */../* | */.. | */./* | */.) fail "Refusing to delete $1" ;;
    /*) ;;
    *) fail "Refusing to delete $1, which is not an absolute path" ;;
  esac
  if [ -e "$1" ]; then
    rm -rf "$1"
    say "Deleted $1"
  fi
}

while [ $# -gt 0 ]; do
  case $1 in
    --data)
      data=1
      shift
      ;;
    *) fail "Unknown option $1" ;;
  esac
done
[ -n "${HOME:-}" ] || fail 'HOME is not set'
case $HOME in
  /*) ;;
  *) fail 'HOME is not an absolute path' ;;
esac

# Where the install script puts them.
share=${XDG_DATA_HOME:-}
case $share in
  /*) ;;
  *) share=$HOME/.local/share ;;
esac
versions=$share/yuyu-code/versions
link=$HOME/.local/bin/yuyu

kettu=''
if [ -L "$link" ]; then
  target=$(readlink "$link")
  case $target in
    "$versions"/*/bin/yuyu) kettu=$target ;;
    *) foreign "$link" ;;
  esac
  [ -x "$kettu" ] || fail "$link links to $kettu, which is missing; nothing was removed"
elif [ -e "$link" ]; then
  foreign "$link"
elif other=$(command -v yuyu 2> /dev/null) && [ -n "$other" ]; then
  foreign "$other"
fi

if [ -n "$kettu" ]; then
  if [ "$(uname -s)" = Linux ]; then
    if [ -z "${XDG_RUNTIME_DIR:-}" ]; then
      uid=$(id -u 2>/dev/null || true)
      if [ -n "$uid" ] && [ -d "/run/user/$uid" ]; then
        XDG_RUNTIME_DIR="/run/user/$uid"
        export XDG_RUNTIME_DIR
      fi
    fi
    if [ -z "${DBUS_SESSION_BUS_ADDRESS:-}" ] && [ -n "${XDG_RUNTIME_DIR:-}" ] && [ -S "${XDG_RUNTIME_DIR%/}/bus" ]; then
      DBUS_SESSION_BUS_ADDRESS="unix:path=${XDG_RUNTIME_DIR%/}/bus"
      export DBUS_SESSION_BUS_ADDRESS
    fi
  fi
  # 卸载前尽力登出账号以归还设备额度；离线或未登录时不阻断卸载流程。
  "$kettu" logout > /dev/null 2>&1 || true
  "$kettu" service uninstall || fail 'Could not remove the service; nothing else was removed'
  # A daemon run by hand, as with yuyu run, would keep running from the files deleted next.
  if "$kettu" status > /dev/null 2>&1; then
    printf '%s running\n' "$mark"
    fail 'A Yuyu Code daemon still runs here outside its service, as yuyu run does; stop it and try again. Only the service was removed'
  fi
  rm -f "$link"
  say "Deleted $link"
fi
remove "$versions"

if [ "$data" = 1 ]; then
  # As src/daemon/paths.ts names them.
  override=$(trimmed "${KETTU_DAEMON_DATA:-}")
  if [ -n "$override" ]; then
    case $override in
      /*) folder=$override ;;
      *) folder=$PWD/$override ;;
    esac
    logs=$folder/logs
  elif [ "$(uname -s)" = Darwin ]; then
    folder="$HOME/Library/Application Support/Yuyu Code Daemon"
    logs="$HOME/Library/Logs/Yuyu Code Daemon"
  else
    xdg=$(trimmed "${XDG_DATA_HOME:-}")
    case $xdg in
      /*) ;;
      *) xdg=$HOME/.local/share ;;
    esac
    state=$(trimmed "${XDG_STATE_HOME:-}")
    case $state in
      /*) ;;
      *) state=$HOME/.local/state ;;
    esac
    folder=$xdg/yuyu-code
    logs=$state/yuyu-code/logs
  fi
  remove "$folder"
  remove "$logs"
fi

printf '%s done\n' "$mark"
