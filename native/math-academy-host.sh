#!/bin/sh
set -eu
test "$1" = 'chrome-extension://gdejildelbenfhefjohighebigmnmame/'
temp=$(/usr/bin/getconf DARWIN_USER_TEMP_DIR)
identity=$(printf '%s' "$0" | /usr/bin/shasum -a 256 | /usr/bin/cut -c1-16)
IFS= read -r endpoint < "$temp/annotationcapture-ma-$identity.endpoint"
case "$endpoint" in
    */*) exit 1 ;;
    ac-ma-*.sock) exec /usr/bin/nc -U "$temp/$endpoint" ;;
    *) exit 1 ;;
esac
