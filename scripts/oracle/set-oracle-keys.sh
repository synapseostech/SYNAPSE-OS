#!/usr/bin/env bash
# Puts one Oracle customer secret key into every place that needs it:
#   Vercel synapse-pharm + synapse-os (Production and Preview, as Secrets)
#   GitHub secrets for the backup and move-imports workflows
# Values are read from a private file and piped straight to the CLIs;
# they are never printed.
#
# Usage:  bash scripts/oracle/set-oracle-keys.sh [path-to-keys-file]
# Keys file (default ~/.config/synapse/oracle.env) holds two lines:
#   OCI_S3_ACCESS_KEY_ID=...
#   OCI_S3_SECRET_ACCESS_KEY=...
set -euo pipefail

KEYS_FILE="${1:-$HOME/.config/synapse/oracle.env}"
TEAM="synapse-os1"
REPO="synapseostech/SYNAPSE-OS"
PROJECTS=(synapse-pharm synapse-os)
NAMES=(OCI_S3_ACCESS_KEY_ID OCI_S3_SECRET_ACCESS_KEY)

[ -f "$KEYS_FILE" ] || { echo "Keys file not found: $KEYS_FILE"; exit 1; }
chmod 600 "$KEYS_FILE"

# Parse KEY=VALUE lines without executing the file.
declare -A VAL
while IFS= read -r line || [ -n "$line" ]; do
  line="${line%$'\r'}"
  [[ -z "$line" || "$line" == \#* || "$line" != *=* ]] && continue
  k="${line%%=*}"; v="${line#*=}"
  k="${k//[[:space:]]/}"
  v="${v#"${v%%[![:space:]]*}"}"; v="${v%"${v##*[![:space:]]}"}"
  v="${v#\"}"; v="${v%\"}"; v="${v#\'}"; v="${v%\'}"
  VAL[$k]="$v"
done < "$KEYS_FILE"

for n in "${NAMES[@]}"; do
  [ -n "${VAL[$n]:-}" ] || { echo "$n is empty or missing in $KEYS_FILE"; exit 1; }
done

for p in "${PROJECTS[@]}"; do
  for n in "${NAMES[@]}"; do
    for e in production preview; do
      printf '%s' "${VAL[$n]}" | vercel env add "$n" --environment "$e" \
        --project "$p" --scope "$TEAM" --sensitive --force --yes >/dev/null
      echo "Vercel  $p  $n  $e  ok"
    done
  done
done

for n in "${NAMES[@]}"; do
  printf '%s' "${VAL[$n]}" | gh secret set "$n" --repo "$REPO" >/dev/null
  echo "GitHub  $n  ok"
done

echo
echo "Done. Redeploy synapse-pharm and synapse-os so the apps pick up the keys."
