#!/bin/sh
# Disposable Nginx container only. The test API listens on the container loopback.
set -eu
[ "${BIZOPS_PROXY_FIXTURE:-}" = isolated ] || exit 1
export API_HOST=mock-api API_PORT=3102 PORT=10000
if API_HOST='mock-api;bad' sh /tmp/proxy.sh 2>/dev/null; then exit 1; fi
if PORT=70000 sh /tmp/proxy.sh 2>/dev/null; then exit 1; fi
cat >/etc/nginx/conf.d/mock.conf <<'EOF'
server {
  listen 127.0.0.1:3102;
  location / { return 200 "$request_method $request_uri $http_x_forwarded_proto"; }
}
EOF
sh /tmp/proxy.sh
nginx
base=http://127.0.0.1:10000
get() { wget -qO- "$base$1"; }
[ "$(get '/api/public/vnpay/config?check=1')" = 'GET /api/public/vnpay/config?check=1 https' ]
[ "$(wget -qO- --post-data='{}' "$base/api/public/payos/webhook")" = 'POST /api/public/payos/webhook https' ]
[ "$(get /api/health)" = 'GET /api/health https' ]
[ "$(get /thanh-toan/vnpay)" = "$(get /index.html)" ]
[ -n "$(get /index.html)" ]
if [ "$1" = storefront ]; then
  wget -SO- "$base/api/internal" 2>&1 | grep -q '404 Not Found'
else
  [ "$(get /api/internal)" = 'GET /api/internal https' ]
fi
wget -SO- "$base/route" 2>&1 | grep -qi 'Content-Security-Policy:'
echo "$1 proxy and SPA PASS"
