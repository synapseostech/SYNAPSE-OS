#!/usr/bin/env bash
# Sets up self-hosted Supabase on a fresh Oracle Ubuntu machine.
#
#   sudo DOMAIN=db.synapseos.tech SITE_URL=https://demo.example bash bootstrap.sh
#
# Safe to re-run: it keeps an existing project and its secrets.
# Secrets are generated here and written to /opt/supabase/.env only; this
# script never prints them. Read them on the machine with
#   sudo sh /opt/supabase/run.sh secrets
set -euo pipefail

: "${DOMAIN:?set DOMAIN, e.g. db.synapseos.tech}"
: "${SITE_URL:?set SITE_URL, the app address auth emails link back to}"
REF="${SUPABASE_REF:-self-hosted/v0.8.6}"
DIR=/opt/supabase
HERE="$(cd "$(dirname "$0")" && pwd)"

log() { printf '===> %s\n' "$*"; }

# Oracle's Ubuntu images reject everything but SSH in iptables, on top of
# the cloud security list. Open web traffic only.
log "Opening ports 80 and 443 in the host firewall"
for port in 80 443; do
  iptables -C INPUT -p tcp --dport "$port" -j ACCEPT 2>/dev/null \
    || iptables -I INPUT 5 -p tcp --dport "$port" -j ACCEPT
done
iptables -C INPUT -p udp --dport 443 -j ACCEPT 2>/dev/null || iptables -I INPUT 5 -p udp --dport 443 -j ACCEPT
DEBIAN_FRONTEND=noninteractive apt-get install -y -q iptables-persistent >/dev/null
netfilter-persistent save >/dev/null

if [ ! -f "$DIR/.env" ]; then
  log "Installing Docker and Supabase ($REF)"
  cd /opt
  curl -fsSL "https://raw.githubusercontent.com/supabase/supabase/${REF}/docker/setup.sh" -o /tmp/supabase-setup.sh
  sh /tmp/supabase-setup.sh --yes --ref "$REF" --project-dir supabase
  cd "$DIR"
  [ -f .env ] || cp .env.example .env
  log "Generating secrets into .env (not printed)"
  sh utils/generate-keys.sh --update-env >/dev/null
  rm -f .env.old
fi
cd "$DIR"
chmod 600 .env

setenv() {  # setenv KEY VALUE: replace or append, value never echoed
  if grep -q "^$1=" .env; then sed -i "s|^$1=.*|$1=$2|" .env; else printf '%s=%s\n' "$1" "$2" >> .env; fi
}
log "Configuring addresses for https://$DOMAIN"
setenv PROXY_DOMAIN "$DOMAIN"
setenv SUPABASE_PUBLIC_URL "https://$DOMAIN"
setenv API_EXTERNAL_URL "https://$DOMAIN/auth/v1"
setenv SITE_URL "$SITE_URL"
setenv ADDITIONAL_REDIRECT_URLS "${ADDITIONAL_REDIRECT_URLS:-$SITE_URL/**}"
# The pooler publishes Postgres (5432, 6543) on the host; keep both on loopback. The cloud
# security list blocks 5432 as well.
setenv POSTGRES_PORT "127.0.0.1:5432"
setenv POOLER_PROXY_PORT_TRANSACTION "127.0.0.1:6543"

# Caddy for HTTPS, our Caddyfile (API only: Studio stays off the internet),
# and our limits.
grep -q 'docker-compose.caddy.yml' .env || sh run.sh config add caddy
cp "$HERE/Caddyfile" volumes/proxy/caddy/Caddyfile
cp "$HERE/docker-compose.synapse.yml" docker-compose.synapse.yml
grep -q 'docker-compose.synapse.yml' .env || sed -i 's|^COMPOSE_FILE=\(.*\)|COMPOSE_FILE=\1:docker-compose.synapse.yml|' .env

log "Starting the stack"
sh run.sh pull >/dev/null
sh run.sh start
sh run.sh status
log "Done. Studio: ssh -L 3000:localhost:3000 ubuntu@$DOMAIN, then http://localhost:3000"
