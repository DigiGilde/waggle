#!/bin/sh
# Render the server-block with runtime env-vars, then exec nginx.
# Only ${OIDC_ISSUER} is substituted: it appears in the CSP `connect-src`
# and `form-action` directives. Per-environment value so staging vs prod
# point at the right Keycloak hostname.

set -eu

: "${OIDC_ISSUER:=}"

envsubst '${OIDC_ISSUER}' \
  < /etc/nginx/templates/default.conf.template \
  > /etc/nginx/conf.d/default.conf

# Validate the rendered config before starting nginx. Faster, clearer error
# if envsubst produced malformed output.
nginx -t
exec nginx -g 'daemon off;'
