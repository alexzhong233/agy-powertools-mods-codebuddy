#!/bin/sh
set -eu

SCRIPT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
INSTALLER="$SCRIPT_DIR/scripts/uninstall.mjs"
MIN_MAJOR=22
MIN_MINOR=13

node_ge_min() {
  v=$1
  case "$v" in v*) v=${v#v} ;; esac
  maj=${v%%.*}
  rest=${v#*.}
  min=${rest%%.*}
  case "$maj" in ''|*[!0-9]*) return 1 ;; esac
  case "$min" in ''|*[!0-9]*) return 1 ;; esac
  if [ "$maj" -gt "$MIN_MAJOR" ]; then return 0; fi
  if [ "$maj" -eq "$MIN_MAJOR" ] && [ "$min" -ge "$MIN_MINOR" ]; then return 0; fi
  return 1
}

find_node() {
  if command -v node >/dev/null 2>&1; then
    if node_ge_min "$(node --version 2>/dev/null)"; then
      printf '%s\n' node
      return 0
    fi
  fi
  return 1
}

HOME_PATH=
PURGE_FLAG=
JSON_FLAG=
while [ "$#" -gt 0 ]; do
  case "$1" in
    --home)
      if [ "$#" -lt 2 ]; then printf '%s\n' 'Missing value for --home' >&2; exit 2; fi
      HOME_PATH=$2
      shift 2
      ;;
    --home=*)
      HOME_PATH=${1#--home=}
      shift
      ;;
    --purge-data)
      PURGE_FLAG=--purge-data
      shift
      ;;
    --json)
      JSON_FLAG=--json
      shift
      ;;
    -h|--help)
      printf '%s\n' 'Usage: sh ./uninstall.sh [--home PATH] [--purge-data] [--json]' >&2
      exit 0
      ;;
    *)
      printf '%s\n' "Unknown argument: $1" >&2
      exit 2
      ;;
  esac
done

NODE=$(find_node) || {
  printf '%s\n' "Node.js >= $MIN_MAJOR.$MIN_MINOR is required." >&2
  exit 1
}

set -- "$INSTALLER"
if [ -n "$HOME_PATH" ]; then set -- "$@" --home "$HOME_PATH"; fi
if [ -n "$PURGE_FLAG" ]; then set -- "$@" "$PURGE_FLAG"; fi
if [ -n "$JSON_FLAG" ]; then set -- "$@" "$JSON_FLAG"; fi

exec "$NODE" "$@"
