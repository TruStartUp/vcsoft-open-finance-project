#!/bin/sh
set -eu

case "${PORTAL_PORT:-}" in
  '' | *[!0-9]*) echo "of-portal: PORTAL_PORT must be set to an integer" >&2; exit 1 ;;
esac

if ! printf '%s' "${API_BASE_URL:-}" | grep -Eq '^https?://[A-Za-z0-9.-]+(:[0-9]{1,5})?/?$'; then
  echo "of-portal: API_BASE_URL must be the absolute http(s) origin of of-api, e.g. https://api.example" >&2
  exit 1
fi

printf '{"apiBaseUrl":"%s"}\n' "${API_BASE_URL%/}" > /usr/share/nginx/html/config.json
echo "of-portal: API base URL ${API_BASE_URL%/}, listening on ${PORTAL_PORT}"
