#!/bin/sh
# Render terminates HTTPS at its edge. Only accept a private service name, never a URL.
set -eu
export LC_ALL=C
: "${API_HOST:?Missing private API_HOST}"
: "${API_PORT:?Missing API_PORT}"
: "${PORT:=10000}"
case "$API_HOST" in
  *[!a-z0-9-]*|[!a-z]*|*-|localhost) echo "Invalid private API_HOST" >&2; exit 1 ;;
esac
[ "${#API_HOST}" -le 63 ] || exit 1
for port in "$API_PORT" "$PORT"; do
  case "$port" in ''|0*|*[!0-9]*) exit 1 ;; esac
  [ "${#port}" -le 5 ] && [ "$port" -le 65535 ] || exit 1
done

# Resolve the stable internal hostname at startup via the container's DNS.
# Keep each site's original API allowlist, SPA fallback, SSE and security headers.
out=/etc/nginx/conf.d/default.conf
sed -e "s/listen 80;/listen $PORT;/" \
    -e '/^  resolver 127\.0\.0\.11 /d' \
    -e '/^  set \$api_origin /d' \
    -e 's|proxy_pass \$api_origin;|proxy_pass http://'"$API_HOST:$API_PORT"';|g' \
    -e 's/X-Forwarded-Proto \$scheme;/X-Forwarded-Proto https;/' \
    -e 's/^map \$scheme \$bizops_hsts/map "https" $bizops_hsts/' \
    /etc/nginx/bizops.conf > "$out"
grep -Fq "listen $PORT;" "$out"
grep -Fq "proxy_pass http://$API_HOST:$API_PORT;" "$out"
if grep -Eq '127\.0\.0\.11|\$api_origin|X-Forwarded-Proto \$scheme' "$out"; then exit 1; fi
nginx -t
