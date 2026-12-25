#!/usr/bin/env bash
# Smoke test a deployed stack: health, readiness, auth, the webhook's refusal of unsigned posts, and (with an API key)
# the main flow: import a small ticketing export twice, make a segment, draft copy and save a campaign. Use a key made
# for this test, so its fans and campaigns stay apart.
# Sending reaches real phones, so it runs only with SMOKE_SEND=1, against a stack whose worker sends to the local
# stand-in for Meta (docker compose --profile demo); it then waits for every message to be delivered and read.
# Usage: scripts/smoke.sh <base-url> [api-key]
set -euo pipefail
BASE="${1:?usage: smoke.sh <base-url> [api-key]}"
KEY="${2:-}"
fail() { echo "SMOKE FAIL: $*" >&2; exit 1; }
status() { curl -s -o /dev/null -w '%{http_code}' "$@"; }
id() { sed -E "s/.*\"$1\":\{\"id\":([0-9]+).*/\1/"; }

[ "$(status "$BASE/healthz")" = 200 ] || fail "healthz"
[ "$(status "$BASE/readyz")" = 200 ] || fail "readyz"
[ "$(status "$BASE/v1/fans")" = 401 ] || fail "fans were listed without a key"
WEBHOOK=$(status -X POST "$BASE/webhooks/whatsapp" -H 'content-type: application/json' -d '{"object":"x","entry":[]}')
[ "$WEBHOOK" = 401 ] || [ "$WEBHOOK" = 503 ] || fail "the webhook took an unsigned post ($WEBHOOK)"

if [ -n "$KEY" ]; then
  AUTH=(-H "authorization: Bearer $KEY")
  JSON=(-H "content-type: application/json")
  CSV="phone,name,event,date,amount,whatsapp opt-in
9000000101,Smoke One,Smoke Test Night,2026-11-14,499,yes
9000000102,Smoke Two,Smoke Test Night,2026-11-14,499,yes
9000000103,Smoke Three,Smoke Test Night,2026-11-14,499,no"
  FIRST=$(curl -sf "$BASE/v1/imports?filename=smoke.csv" "${AUTH[@]}" -H 'content-type: text/csv' --data-binary "$CSV") || fail "import"
  echo "$FIRST" | grep -q '"ticketsAdded":3' || fail "the import did not add 3 tickets: $FIRST"
  curl -sf "$BASE/v1/imports?filename=smoke.csv" "${AUTH[@]}" -H 'content-type: text/csv' --data-binary "$CSV" | grep -q '"duplicates":3' ||
    fail "importing the file again added tickets"
  SEGMENT=$(curl -sf "$BASE/v1/segments" "${AUTH[@]}" "${JSON[@]}" -d '{"name":"smoke test","rules":{"minEvents":1}}') || fail "make a segment"
  echo "$SEGMENT" | grep -q '"reachable":' || fail "the segment has no counts"
  SEGMENT_ID=$(echo "$SEGMENT" | id segment)
  COPY=$(curl -sf "$BASE/v1/copy" "${AUTH[@]}" "${JSON[@]}" -d '{"brief":"Doors at 8.","event":"Smoke Test Night","date":"2026-11-14"}') ||
    fail "draft copy"
  echo "$COPY" | grep -q '"by":"\(claude\|rules\)"' || fail "the copy came from nowhere: $COPY"
  CAMPAIGN=$(curl -sf "$BASE/v1/campaigns" "${AUTH[@]}" "${JSON[@]}" \
    -d "{\"name\":\"smoke test\",\"segmentId\":$SEGMENT_ID,\"templateName\":\"gig_update\",\"copy\":\"Doors at 8.\"}") || fail "save a campaign"
  CAMPAIGN_ID=$(echo "$CAMPAIGN" | id campaign)
  echo "$CAMPAIGN" | grep -q '"status":"draft"' || fail "a new campaign is not a draft"

  if [ "${SMOKE_SEND:-0}" = 1 ]; then
    curl -sf -X PUT "$BASE/v1/venue" "${AUTH[@]}" "${JSON[@]}" -d "{\"name\":\"Smoke Venue\",\"whatsappPhoneNumberId\":\"$(date +%s)$RANDOM\"}" >/dev/null ||
      fail "set the venue's number"
    curl -sf -X POST "$BASE/v1/campaigns/$CAMPAIGN_ID/send" "${AUTH[@]}" | grep -q '"recipients":2' || fail "send to the 2 fans who opted in"
    [ "$(status -X POST "$BASE/v1/campaigns/$CAMPAIGN_ID/send" "${AUTH[@]}")" = 409 ] || fail "a campaign was sent twice"
    for _ in $(seq 1 30); do curl -sf "$BASE/v1/campaigns/$CAMPAIGN_ID" "${AUTH[@]}" | grep -q '"read":2' && break; sleep 1; done
    curl -sf "$BASE/v1/campaigns/$CAMPAIGN_ID" "${AUTH[@]}" | grep -q '"read":2' || fail "the messages were not delivered and read"
  fi
fi
echo "smoke ok: $BASE"
