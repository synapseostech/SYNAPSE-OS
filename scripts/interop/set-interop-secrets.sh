#!/usr/bin/env bash
# Generates the interoperability secrets and sets them on Vercel synapse-os
# (Production and Preview). Nothing is printed.
#
#   INTEROP_SECRETS_KEY   32 random bytes, hex. Encrypts facility connection
#                         secrets (DHIS2 tokens, insurer keys). LOSING IT MAKES
#                         STORED CONNECTION SECRETS UNREADABLE.
#   INTEROP_TOKEN_SECRET  48 random bytes, base64. Signs FHIR partner tokens.
#   INTEROP_LOG_SALT      16 random bytes, hex. Salts hashed ids in exchange logs.
#   FHIR_BASE_URL         public FHIR base (not secret).
#
# Generated values are kept in ~/.config/synapse/interop.env (mode 600).
# Copy that file into your password manager.
#
# A secret that already exists on Vercel is left alone, so re-running is safe.
# Rotating INTEROP_SECRETS_KEY means re-entering every stored connection
# secret, so this script never does it.
#
# Usage: bash scripts/interop/set-interop-secrets.sh
set -euo pipefail

TEAM="synapse-os1"
PROJECT="synapse-os"
FHIR_BASE="https://www.synapseos.tech/fhir"
STORE="$HOME/.config/synapse/interop.env"

command -v openssl >/dev/null || { echo "openssl is required"; exit 1; }
mkdir -p "$(dirname "$STORE")"
touch "$STORE"
chmod 600 "$STORE"

if ! existing="$(vercel env ls production --scope "$TEAM" --project "$PROJECT" 2>/dev/null | awk '{print $1}')"; then
  echo "Could not list Vercel variables. Run 'vercel login' and try again."
  exit 1
fi

stored() { grep -E "^$1=" "$STORE" | head -1 | cut -d= -f2- || true; }

value_for() {
  local name="$1" v
  v="$(stored "$name")"
  if [ -z "$v" ]; then
    case "$name" in
      INTEROP_SECRETS_KEY)  v="$(openssl rand -hex 32)" ;;
      INTEROP_TOKEN_SECRET) v="$(openssl rand -base64 48 | tr -d '\n')" ;;
      INTEROP_LOG_SALT)     v="$(openssl rand -hex 16)" ;;
    esac
    printf '%s=%s\n' "$name" "$v" >> "$STORE"
  fi
  printf '%s' "$v"
}

for name in INTEROP_SECRETS_KEY INTEROP_TOKEN_SECRET INTEROP_LOG_SALT; do
  if grep -qx "$name" <<<"$existing"; then
    echo "Vercel  $name  already set, left alone"
    continue
  fi
  val="$(value_for "$name")"
  for e in production preview; do
    printf '%s' "$val" | vercel env add "$name" --environment "$e" \
      --project "$PROJECT" --scope "$TEAM" --sensitive --yes >/dev/null
    echo "Vercel  $name  $e  ok"
  done
done

for e in production preview; do
  printf '%s' "$FHIR_BASE" | vercel env add FHIR_BASE_URL --environment "$e" \
    --project "$PROJECT" --scope "$TEAM" --no-sensitive --force --yes >/dev/null
  echo "Vercel  FHIR_BASE_URL  $e  ok"
done

echo
echo "Done. Values are saved in $STORE: copy that file into your password manager."
echo "Then redeploy synapse-os so the FHIR server and the integrations page use them."
