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

read_systemd_user_env() {
  command -v systemctl > /dev/null 2>&1 || return 1
  if env_out=$(systemctl --user show-environment < /dev/null 2> /dev/null); then
    printf '%s\n' "$env_out"
    return 0
  fi
  user_name=${USER:-${LOGNAME:-}}
  if [ -z "$user_name" ]; then
    user_name=$(id -un 2> /dev/null || true)
  fi
  case $user_name in
    '' | . | .. | -* | *' '* | *'	'* | */* | *\\* | *@*) return 1 ;;
  esac
  systemctl --machine="$user_name@.host" --user show-environment < /dev/null 2> /dev/null
}

systemd_env_value() {
  raw=$(printf '%s\n' "$1" | awk -v key="$2" 'index($0, key "=") == 1 { print substr($0, length(key) + 2); exit }')
  case $raw in
    \"*\")
      raw=${raw#\"}
      raw=${raw%\"}
      ;;
    \'*\')
      raw=${raw#\'}
      raw=${raw%\'}
      ;;
  esac
  printf '%s' "$raw"
}

if [ "$(uname -s)" = Linux ]; then
  if [ -z "${XDG_RUNTIME_DIR:-}" ]; then
    uid=$(id -u 2> /dev/null || true)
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
    */../* | */.. | */./* | */.) foreign "$link" ;;
    "$versions"/*/bin/yuyu) kettu=$target ;;
    /*/yuyu-code/versions/[0-9]*.[0-9]*.[0-9]*/bin/yuyu | /*/yuyu-code/versions/current/bin/yuyu)
      kettu=$target
      versions=${target%/bin/yuyu}
      versions=${versions%/*}
      ;;
    *) foreign "$link" ;;
  esac
  [ -x "$kettu" ] || fail "$link links to $kettu, which is missing; nothing was removed"
elif [ -e "$link" ]; then
  foreign "$link"
elif other=$(command -v yuyu 2> /dev/null) && [ -n "$other" ]; then
  foreign "$other"
fi

running_data=''
if [ -n "$kettu" ]; then
  if [ "$data" = 1 ]; then
    running_data=$("$kettu" status 2> /dev/null | awk '/^Data folder:[[:space:]]+/ { sub(/^Data folder:[[:space:]]+/, ""); print; exit }' || true)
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
    remove "$folder"
    remove "$logs"
  elif [ "$(uname -s)" = Darwin ]; then
    folder="$HOME/Library/Application Support/Yuyu Code Daemon"
    logs="$HOME/Library/Logs/Yuyu Code Daemon"
    remove "$folder"
    remove "$logs"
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
    remove "$folder"
    remove "$logs"
    if [ -n "$running_data" ] && [ "$running_data" != "$folder" ]; then
      case $running_data in
        /*/yuyu-code) remove "$running_data" ;;
      esac
    fi
    if mgr_env=$(read_systemd_user_env); then
      mgr_home=$(systemd_env_value "$mgr_env" HOME)
      if [ -z "$mgr_home" ] || [ "$mgr_home" = "$HOME" ]; then
        mgr_xdg=$(systemd_env_value "$mgr_env" XDG_DATA_HOME)
        case $mgr_xdg in
          /*) ;;
          *) mgr_xdg=$HOME/.local/share ;;
        esac
        mgr_state=$(systemd_env_value "$mgr_env" XDG_STATE_HOME)
        case $mgr_state in
          /*) ;;
          *) mgr_state=$HOME/.local/state ;;
        esac
        mgr_folder=$mgr_xdg/yuyu-code
        mgr_logs=$mgr_state/yuyu-code/logs
        if [ "$mgr_folder" != "$folder" ] && [ "$mgr_folder" != "$running_data" ]; then
          remove "$mgr_folder"
        fi
        if [ "$mgr_logs" != "$logs" ]; then
          remove "$mgr_logs"
        fi
      fi
    fi
  fi
fi

printf '%s done\n' "$mark"
