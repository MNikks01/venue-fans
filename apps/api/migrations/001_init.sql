CREATE TABLE api_keys (
  id          bigserial PRIMARY KEY,
  name        text NOT NULL,
  key_hash    char(64) NOT NULL UNIQUE,
  created_at  timestamptz NOT NULL DEFAULT now(),
  revoked_at  timestamptz
);

-- One venue per API key, and the WhatsApp Business number it sends from.
CREATE TABLE venues (
  api_key_id          bigint PRIMARY KEY REFERENCES api_keys(id),
  name                text NOT NULL,
  city                text,
  wa_phone_number_id  text UNIQUE,
  updated_at          timestamptz NOT NULL DEFAULT now()
);

-- A person who bought a ticket, one row per venue and phone number. The counts are kept up to date by each import,
-- so segments read only this table.
CREATE TABLE fans (
  id               bigserial PRIMARY KEY,
  api_key_id       bigint NOT NULL REFERENCES api_keys(id),
  -- Digits with the country code, as WhatsApp takes it: 919876543210.
  phone            text NOT NULL CHECK (phone ~ '^[1-9][0-9]{9,14}$'),
  name             text,
  email            text,
  city             text,
  opted_in_at      timestamptz,
  -- Set by STOP or by WhatsApp reporting an opt-out; an import never clears it.
  opted_out_at     timestamptz,
  events_attended  int NOT NULL DEFAULT 0,
  tickets          int NOT NULL DEFAULT 0,
  spend_paise      bigint NOT NULL DEFAULT 0,
  first_attended   date,
  last_attended    date,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (api_key_id, phone)
);
CREATE INDEX fans_list_idx ON fans (api_key_id, last_attended DESC NULLS LAST, id DESC);

CREATE TABLE events (
  id          bigserial PRIMARY KEY,
  api_key_id  bigint NOT NULL REFERENCES api_keys(id),
  name        text NOT NULL,
  starts_on   date NOT NULL,
  UNIQUE (api_key_id, name, starts_on)
);

CREATE TABLE imports (
  id             bigserial PRIMARY KEY,
  api_key_id     bigint NOT NULL REFERENCES api_keys(id),
  filename       text NOT NULL,
  rows           int NOT NULL,
  fans_added     int NOT NULL,
  fans_updated   int NOT NULL,
  tickets_added  int NOT NULL,
  duplicates     int NOT NULL,
  skipped        int NOT NULL,
  -- The first few rows that could not be read: [{row, reason}].
  problems       jsonb NOT NULL DEFAULT '[]',
  created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX imports_owner_idx ON imports (api_key_id, id DESC);

CREATE TABLE tickets (
  id            bigserial PRIMARY KEY,
  api_key_id    bigint NOT NULL REFERENCES api_keys(id),
  fan_id        bigint NOT NULL REFERENCES fans(id),
  event_id      bigint NOT NULL REFERENCES events(id),
  import_id     bigint NOT NULL REFERENCES imports(id),
  -- The ticketing system's booking id, or a hash of the row when the export has none, so importing a file twice
  -- adds nothing.
  ref           text NOT NULL,
  quantity      int NOT NULL CHECK (quantity > 0),
  amount_paise  bigint NOT NULL CHECK (amount_paise >= 0),
  UNIQUE (api_key_id, ref)
);
CREATE INDEX tickets_fan_idx ON tickets (fan_id);
CREATE INDEX tickets_event_idx ON tickets (event_id, fan_id);

-- rules: {minEvents, attendedWithinDays, notAttendedWithinDays, cities, eventIds, minSpend}, every part optional.
CREATE TABLE segments (
  id          bigserial PRIMARY KEY,
  api_key_id  bigint NOT NULL REFERENCES api_keys(id),
  name        text NOT NULL,
  rules       jsonb NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX segments_owner_idx ON segments (api_key_id, id DESC);

CREATE TABLE campaigns (
  id                 bigserial PRIMARY KEY,
  api_key_id         bigint NOT NULL REFERENCES api_keys(id),
  segment_id         bigint NOT NULL REFERENCES segments(id),
  name               text NOT NULL,
  -- An approved Meta template whose body is "{{1}}" (first name) and "{{2}}" (this copy).
  template_name      text NOT NULL,
  template_language  text NOT NULL,
  copy               text NOT NULL,
  copy_by            text NOT NULL CHECK (copy_by IN ('claude', 'rules', 'person')),
  recipients         int,
  sent_at            timestamptz,
  created_at         timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX campaigns_owner_idx ON campaigns (api_key_id, id DESC);

-- One WhatsApp message per campaign and fan, written when the campaign is sent and delivered by the worker.
CREATE TABLE messages (
  id            bigserial PRIMARY KEY,
  campaign_id   bigint NOT NULL REFERENCES campaigns(id),
  api_key_id    bigint NOT NULL REFERENCES api_keys(id),
  fan_id        bigint NOT NULL REFERENCES fans(id),
  status        text NOT NULL DEFAULT 'queued'
                CHECK (status IN ('queued', 'sending', 'unconfirmed', 'sent', 'delivered', 'read', 'skipped', 'cancelled', 'failed')),
  attempts      int NOT NULL DEFAULT 0,
  run_after     timestamptz NOT NULL DEFAULT now(),
  locked_until  timestamptz,
  provider_id   text,
  error         text,
  created_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (campaign_id, fan_id)
);
CREATE INDEX messages_queue_idx ON messages (run_after, id) WHERE status = 'queued';
CREATE INDEX messages_lost_idx ON messages (locked_until) WHERE status = 'sending';
CREATE INDEX messages_fan_idx ON messages (fan_id) WHERE status = 'queued';

CREATE TABLE idempotency_keys (
  api_key_id    bigint NOT NULL REFERENCES api_keys(id),
  key           text NOT NULL,
  request_hash  char(64) NOT NULL,
  status_code   int,
  response      jsonb,
  created_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (api_key_id, key)
);
