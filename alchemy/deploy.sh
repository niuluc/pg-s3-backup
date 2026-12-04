#!/usr/bin/env bash
set -Eeuo pipefail
cd "$(dirname "$0")"

action="${1:-}"
case "$action" in
  plan | deploy | drift) ;;
  *) echo "usage: $0 plan|deploy|drift [alchemy flags, e.g. --yes]" >&2; exit 2 ;;
esac
shift
for arg in "$@"; do
  case "$arg" in
    --stage | --stage=* | --profile | --profile=*)
      echo "refusing: $arg; the stage is always prod and the profile comes from ALCHEMY_PROFILE" >&2
      exit 2
      ;;
  esac
done

# Without CLOUDFLARE_ACCOUNT_ID, Alchemy ignores CLOUDFLARE_API_TOKEN and silently uses the profile login.
if [ -n "${CLOUDFLARE_API_TOKEN:-}" ] && [ -z "${CLOUDFLARE_ACCOUNT_ID:-}" ]; then
  echo "refusing: CLOUDFLARE_API_TOKEN is set but CLOUDFLARE_ACCOUNT_ID is not" >&2
  exit 2
fi

# Env auth uses INFISICAL_API_URL; a stored profile ignores it and defaults to Infisical Cloud.
infisical_url="https://secrets.kubaszwajka.com"
export INFISICAL_API_URL="${INFISICAL_API_URL:-$infisical_url}"
if [ -n "${INFISICAL_TOKEN:-}" ] || [ -n "${INFISICAL_IDENTITY_ID:-}" ]; then
  if [ "${INFISICAL_API_URL%/}" != "$infisical_url" ]; then
    echo "refusing: env auth would use INFISICAL_API_URL=$INFISICAL_API_URL, expected $infisical_url" >&2
    exit 1
  fi
else
  profile="${ALCHEMY_PROFILE:-default}"
  profile_file="${ALCHEMY_HOME:-$HOME/.alchemy}/profiles/$profile/infisical.json"
  if [ ! -f "$profile_file" ]; then
    echo "refusing: no Infisical login. Run: bunx alchemy profile edit --add Infisical (apiBaseUrl $infisical_url), or set INFISICAL_TOKEN" >&2
    exit 1
  fi
  # Print only the stored apiBaseUrl, never other fields (the file holds credentials).
  profile_url="$(bun -e '
    const find = (v) => {
      if (v && typeof v === "object") {
        if (typeof v.apiBaseUrl === "string") return v.apiBaseUrl;
        for (const x of Object.values(v)) { const r = find(x); if (r) return r; }
      }
      return "";
    };
    console.log(find(JSON.parse(require("fs").readFileSync(process.argv.at(-1), "utf8"))));
  ' "$profile_file")"
  if [ "${profile_url%/}" != "$infisical_url" ]; then
    echo "refusing: Alchemy profile '$profile' points Infisical at '${profile_url:-Infisical Cloud (default)}', expected $infisical_url." >&2
    echo "Fix: bunx alchemy profile edit --add Infisical, and set apiBaseUrl to $infisical_url" >&2
    exit 1
  fi
fi

[ -d node_modules ] || bun install --frozen-lockfile
exec bunx alchemy "$action" --stage prod "$@"
