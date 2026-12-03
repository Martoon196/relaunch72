-- 0161: KPUK deal-portal marketing preferences (unsubscribe and pause) received in Growth HQ. Additive only: no existing
-- row, table, policy or function is changed, and nothing is sent.
--
-- The KPUK deal portal sends a signed event when an investor unsubscribes from deal drops or is paused
-- (orchestrator/src/integrations/kpuk-preferences/intake.ts). These are MARKETING preferences, and they live here, in their
-- own register, on purpose:
--  * NOT in app.contact_points.consent_status, app.communication_suppression_events or app.communication_consent_events.
--    The staff send gate app_private.ghq_point_blocked (0160) refuses a one-to-one send when consent_status is
--    'opted_out', when ANY purpose's latest email suppression is 'suppressed', or when ANY purpose's latest email consent
--    is denied or withdrawn. A marketing unsubscribe written there would stop staff replying to that investor.
--  * NOT in app_private.email_address_blocks (0153). That is the email-wide ledger of hard bounces, spam complaints and
--    provider unsubscribes, pinned to the Martin Howard Property and Property Predator workspaces.
-- Only a KPUK marketing send asks this register (app_private.kpuk_marketing_blocked). One-to-one and transactional email
-- are never blocked by it.
--
-- Rules (the portal's contract, docs/kpuk-preference-sync.md):
--  * Idempotent per event id: the same body again changes nothing; a different body under a used id is a conflict.
--  * Ordered per portal investor: an event applies only when its sequence is greater than the last one applied for that
--    investor. An older or re-sent event is recorded as 'stale' and changes nothing, so a delayed event can never undo a
--    later restriction.
--  * Restrictions only rise: a pause never lowers an unsubscribe. Nothing here lifts a row; there is no re-subscribe.
--  * An address with no Key Properties contact point is recorded here all the same. No contact, contact point, lead,
--    task or activity is ever created or changed.
-- Stored: the address, state, source, portal investor id, event ids, sequence and times. No body or provider payload.
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='60s';

DO $role$
BEGIN
  IF NOT EXISTS(SELECT 1 FROM pg_catalog.pg_roles WHERE rolname='r72_kpuk_preference_definer') THEN
    CREATE ROLE r72_kpuk_preference_definer NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
  END IF;
  IF NOT EXISTS(SELECT 1 FROM pg_catalog.pg_roles WHERE rolname='r72_kpuk_preference_definer' AND NOT rolcanlogin AND NOT rolinherit
      AND NOT rolsuper AND NOT rolcreatedb AND NOT rolcreaterole AND NOT rolreplication AND NOT rolbypassrls)
    OR EXISTS(SELECT 1 FROM pg_catalog.pg_auth_members m JOIN pg_catalog.pg_roles r ON r.oid=m.member
      WHERE r.rolname='r72_kpuk_preference_definer') THEN
    RAISE EXCEPTION 'Unsafe KPUK preference function-owner attributes' USING ERRCODE='42501';
  END IF;
  IF EXISTS(SELECT 1 FROM pg_catalog.pg_auth_members m JOIN pg_catalog.pg_roles p ON p.oid=m.roleid
      JOIN pg_catalog.pg_roles c ON c.oid=m.member
    WHERE p.rolname='r72_kpuk_preference_definer' AND c.rolname NOT IN ('r72_owner',current_user)) THEN
    RAISE EXCEPTION 'Runtime membership in KPUK preference function owner denied' USING ERRCODE='42501';
  END IF;
  GRANT r72_kpuk_preference_definer TO r72_owner;
END $role$;

-- The membership helpers belong to r72_security_definer.
SET LOCAL ROLE r72_security_definer;
GRANT EXECUTE ON FUNCTION app_private.has_active_workspace_membership(uuid,uuid), app_private.can_write_workspace(uuid,uuid)
  TO r72_kpuk_preference_definer;
RESET ROLE;

SET LOCAL ROLE r72_owner;
REVOKE ALL ON ALL TABLES IN SCHEMA app FROM r72_kpuk_preference_definer;
REVOKE ALL ON ALL TABLES IN SCHEMA app_private FROM r72_kpuk_preference_definer;
GRANT USAGE ON SCHEMA app, app_private TO r72_kpuk_preference_definer;
GRANT EXECUTE ON FUNCTION app_private.current_workspace_id(), app_private.current_user_id() TO r72_kpuk_preference_definer;

-- One row per brand workspace and address: the current marketing restriction. Never deleted or lowered by the receiver.
CREATE TABLE app_private.kpuk_marketing_preferences (
  workspace_id uuid NOT NULL REFERENCES app.workspaces(id) ON DELETE RESTRICT,
  email text NOT NULL CHECK (email=lower(btrim(email)) AND length(email) BETWEEN 3 AND 320
    AND email ~ '^[^[:space:]@<>]+@[^[:space:]@<>]+\.[^[:space:]@<>]+$'),
  state text NOT NULL CHECK (state IN ('unsubscribed','paused')),
  source text NOT NULL CHECK (source IN ('unsubscribe_link','admin','brevo_blocklist')),
  investor_id integer NOT NULL CHECK (investor_id>0),
  -- Informational: a Key Properties email point that carried the address when the last event applied (no foreign key,
  -- so the restriction outlives a removed point). NULL when the address was unknown.
  contact_point_id uuid,
  first_event_id uuid NOT NULL,
  last_event_id uuid NOT NULL,
  first_occurred_at timestamptz NOT NULL,
  occurred_at timestamptz NOT NULL,
  unsubscribed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (workspace_id, email),
  CHECK ((state='unsubscribed') = (unsubscribed_at IS NOT NULL))
);

-- The ordering cursor: the last sequence applied per portal investor.
CREATE TABLE app_private.kpuk_preference_cursors (
  workspace_id uuid NOT NULL REFERENCES app.workspaces(id) ON DELETE RESTRICT,
  investor_id integer NOT NULL CHECK (investor_id>0),
  last_sequence bigint NOT NULL CHECK (last_sequence>0),
  last_event_id uuid NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (workspace_id, investor_id)
);

-- Every event received, once: its body hash (for replay and conflict), its order and what it did. No address.
CREATE TABLE app_private.kpuk_preference_events (
  workspace_id uuid NOT NULL REFERENCES app.workspaces(id) ON DELETE RESTRICT,
  event_id uuid NOT NULL,
  body_sha256 bytea NOT NULL CHECK (octet_length(body_sha256)=32),
  investor_id integer NOT NULL CHECK (investor_id>0),
  sequence bigint NOT NULL CHECK (sequence>0),
  state text NOT NULL CHECK (state IN ('unsubscribed','paused')),
  source text NOT NULL CHECK (source IN ('unsubscribe_link','admin','brevo_blocklist')),
  outcome text NOT NULL CHECK (outcome IN ('applied','kept_unsubscribed','stale')),
  matched_points integer NOT NULL CHECK (matched_points>=0),
  occurred_at timestamptz NOT NULL,
  received_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  received_by_user_id uuid NOT NULL,
  PRIMARY KEY (workspace_id, event_id)
);
CREATE INDEX kpuk_preference_events_investor ON app_private.kpuk_preference_events(workspace_id, investor_id, sequence DESC);

ALTER TABLE app_private.kpuk_marketing_preferences ENABLE ROW LEVEL SECURITY;
ALTER TABLE app_private.kpuk_marketing_preferences FORCE ROW LEVEL SECURITY;
ALTER TABLE app_private.kpuk_preference_cursors ENABLE ROW LEVEL SECURITY;
ALTER TABLE app_private.kpuk_preference_cursors FORCE ROW LEVEL SECURITY;
ALTER TABLE app_private.kpuk_preference_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE app_private.kpuk_preference_events FORCE ROW LEVEL SECURITY;
REVOKE ALL ON app_private.kpuk_marketing_preferences, app_private.kpuk_preference_cursors, app_private.kpuk_preference_events FROM PUBLIC;
CREATE POLICY kpuk_marketing_preferences_definer ON app_private.kpuk_marketing_preferences TO r72_kpuk_preference_definer
  USING (workspace_id=app_private.current_workspace_id()) WITH CHECK (workspace_id=app_private.current_workspace_id());
CREATE POLICY kpuk_preference_cursors_definer ON app_private.kpuk_preference_cursors TO r72_kpuk_preference_definer
  USING (workspace_id=app_private.current_workspace_id()) WITH CHECK (workspace_id=app_private.current_workspace_id());
CREATE POLICY kpuk_preference_events_definer ON app_private.kpuk_preference_events TO r72_kpuk_preference_definer
  USING (workspace_id=app_private.current_workspace_id()) WITH CHECK (workspace_id=app_private.current_workspace_id());
CREATE POLICY kpuk_marketing_preferences_owner_all ON app_private.kpuk_marketing_preferences FOR ALL TO r72_owner USING (true) WITH CHECK (true);
CREATE POLICY kpuk_preference_cursors_owner_all ON app_private.kpuk_preference_cursors FOR ALL TO r72_owner USING (true) WITH CHECK (true);
CREATE POLICY kpuk_preference_events_owner_all ON app_private.kpuk_preference_events FOR ALL TO r72_owner USING (true) WITH CHECK (true);
INSERT INTO app_private.workspace_table_registry(schema_name,table_name,workspace_column) VALUES
  ('app_private','kpuk_marketing_preferences','workspace_id'),
  ('app_private','kpuk_preference_cursors','workspace_id'),
  ('app_private','kpuk_preference_events','workspace_id');
-- No DELETE anywhere, and no UPDATE of the address, the first event or the first time.
GRANT SELECT, INSERT, UPDATE (state, source, investor_id, contact_point_id, last_event_id, occurred_at, unsubscribed_at, updated_at)
  ON app_private.kpuk_marketing_preferences TO r72_kpuk_preference_definer;
GRANT SELECT, INSERT, UPDATE (last_sequence, last_event_id, updated_at) ON app_private.kpuk_preference_cursors TO r72_kpuk_preference_definer;
GRANT SELECT, INSERT ON app_private.kpuk_preference_events TO r72_kpuk_preference_definer;

-- Exactly what the functions below read in the shared tables: the brand's own email points, read only.
CREATE POLICY kpuk_preference_points ON app.contact_points FOR SELECT TO r72_kpuk_preference_definer
  USING (workspace_id=app_private.current_workspace_id());
GRANT SELECT (id, workspace_id, kind, normalized_value, deleted_at, created_at) ON app.contact_points TO r72_kpuk_preference_definer;
GRANT CREATE ON SCHEMA app_private TO r72_kpuk_preference_definer;
RESET ROLE;

SET LOCAL ROLE r72_kpuk_preference_definer;

-- Apply one portal event in the caller's current workspace. The caller is the receiver's integration user, who must be
-- an active member allowed to write there. Returns what happened: 'applied', 'kept_unsubscribed' (a pause after an
-- unsubscribe: the order advances, the unsubscribe stays), or 'stale' (not newer than the last applied for the
-- investor: nothing changes); replayed is true for the same event again. A used event id with another body raises
-- 'kpuk:event_conflict'.
CREATE FUNCTION app_private.kpuk_preference_apply(p_event_id uuid, p_body_sha256 bytea, p_investor_id integer,
  p_sequence bigint, p_email text, p_state text, p_source text, p_occurred_at timestamptz)
RETURNS TABLE (outcome text, matched_points integer, replayed boolean)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $f$
DECLARE
  v_ws uuid := app_private.current_workspace_id(); v_caller uuid := app_private.current_user_id();
  v_email text := lower(btrim(p_email)); v_event app_private.kpuk_preference_events%ROWTYPE;
  v_cursor app_private.kpuk_preference_cursors%ROWTYPE; v_pref app_private.kpuk_marketing_preferences%ROWTYPE;
  v_outcome text; v_points integer; v_point uuid; v_at timestamptz := clock_timestamp();
BEGIN
  IF v_ws IS NULL OR v_caller IS NULL OR NOT app_private.can_write_workspace(v_caller, v_ws) THEN
    RAISE EXCEPTION 'kpuk:forbidden' USING ERRCODE='42501';
  END IF;
  IF p_event_id IS NULL OR p_body_sha256 IS NULL OR octet_length(p_body_sha256)<>32 OR p_investor_id IS NULL OR p_investor_id<1
     OR p_sequence IS NULL OR p_sequence<1 OR p_state IS NULL OR p_state NOT IN ('unsubscribed','paused')
     OR p_source IS NULL OR p_source NOT IN ('unsubscribe_link','admin','brevo_blocklist')
     OR p_occurred_at IS NULL OR p_occurred_at>statement_timestamp()+interval '1 day'
     OR v_email IS NULL OR length(v_email) NOT BETWEEN 3 AND 320 OR v_email !~ '^[^[:space:]@<>]+@[^[:space:]@<>]+\.[^[:space:]@<>]+$' THEN
    RAISE EXCEPTION 'kpuk:invalid_event' USING ERRCODE='22023';
  END IF;

  -- The event, then the investor's order, then the address: always in this order, so concurrent deliveries serialise.
  PERFORM pg_advisory_xact_lock(hashtextextended(v_ws::text||':kpuk-preference-event:'||p_event_id::text, 0));
  SELECT * INTO v_event FROM app_private.kpuk_preference_events e WHERE e.workspace_id=v_ws AND e.event_id=p_event_id;
  IF FOUND THEN
    IF v_event.body_sha256<>p_body_sha256 THEN RAISE EXCEPTION 'kpuk:event_conflict' USING ERRCODE='23505'; END IF;
    RETURN QUERY SELECT v_event.outcome, v_event.matched_points, true; RETURN;
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(v_ws::text||':kpuk-preference-investor:'||p_investor_id::text, 0));
  PERFORM pg_advisory_xact_lock(hashtextextended(v_ws::text||':kpuk-preference-email:'||v_email, 0));

  SELECT count(*)::integer, (array_agg(p.id ORDER BY p.created_at, p.id))[1] INTO v_points, v_point
  FROM app.contact_points p
  WHERE p.workspace_id=v_ws AND p.kind='email' AND p.normalized_value=v_email AND p.deleted_at IS NULL;

  SELECT * INTO v_cursor FROM app_private.kpuk_preference_cursors c WHERE c.workspace_id=v_ws AND c.investor_id=p_investor_id;
  IF FOUND AND p_sequence<=v_cursor.last_sequence THEN
    v_outcome := 'stale';
  ELSE
    IF FOUND THEN
      UPDATE app_private.kpuk_preference_cursors SET last_sequence=p_sequence, last_event_id=p_event_id, updated_at=v_at
      WHERE workspace_id=v_ws AND investor_id=p_investor_id;
    ELSE
      INSERT INTO app_private.kpuk_preference_cursors(workspace_id, investor_id, last_sequence, last_event_id, updated_at)
      VALUES (v_ws, p_investor_id, p_sequence, p_event_id, v_at);
    END IF;
    SELECT * INTO v_pref FROM app_private.kpuk_marketing_preferences x WHERE x.workspace_id=v_ws AND x.email=v_email;
    IF NOT FOUND THEN
      INSERT INTO app_private.kpuk_marketing_preferences(workspace_id, email, state, source, investor_id, contact_point_id,
          first_event_id, last_event_id, first_occurred_at, occurred_at, unsubscribed_at, created_at, updated_at)
      VALUES (v_ws, v_email, p_state, p_source, p_investor_id, v_point, p_event_id, p_event_id, p_occurred_at, p_occurred_at,
        CASE WHEN p_state='unsubscribed' THEN p_occurred_at END, v_at, v_at);
      v_outcome := 'applied';
    ELSIF v_pref.state='unsubscribed' AND p_state='paused' THEN
      -- A pause never lowers an unsubscribe.
      UPDATE app_private.kpuk_marketing_preferences SET investor_id=p_investor_id, contact_point_id=coalesce(v_point, contact_point_id),
        last_event_id=p_event_id, updated_at=v_at
      WHERE workspace_id=v_ws AND email=v_email;
      v_outcome := 'kept_unsubscribed';
    ELSE
      UPDATE app_private.kpuk_marketing_preferences SET state=p_state, source=p_source, investor_id=p_investor_id,
        contact_point_id=coalesce(v_point, contact_point_id), last_event_id=p_event_id, occurred_at=greatest(occurred_at, p_occurred_at),
        unsubscribed_at=CASE WHEN p_state='unsubscribed' THEN coalesce(unsubscribed_at, p_occurred_at) END, updated_at=v_at
      WHERE workspace_id=v_ws AND email=v_email;
      v_outcome := 'applied';
    END IF;
  END IF;

  INSERT INTO app_private.kpuk_preference_events(workspace_id, event_id, body_sha256, investor_id, sequence, state, source,
      outcome, matched_points, occurred_at, received_at, received_by_user_id)
  VALUES (v_ws, p_event_id, p_body_sha256, p_investor_id, p_sequence, p_state, p_source, v_outcome, v_points, p_occurred_at, v_at, v_caller);
  RETURN QUERY SELECT v_outcome, v_points, false;
END
$f$;

-- What a send asks, in the caller's current workspace: does a KPUK portal preference stop this email for this purpose?
-- Only 'marketing' can be blocked. 'one_to_one' (a member of staff writing or replying to one person) and
-- 'transactional' (sign-in links, receipts, account notices) always answer blocked=false here; their own gates
-- (ghq_point_blocked, email_address_blocks, the provider's suppressions) are unchanged.
CREATE FUNCTION app_private.kpuk_marketing_blocked(p_email text, p_purpose text)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $f$
DECLARE v_ws uuid := app_private.current_workspace_id(); v_pref app_private.kpuk_marketing_preferences%ROWTYPE;
BEGIN
  IF v_ws IS NULL OR NOT app_private.has_active_workspace_membership(app_private.current_user_id(), v_ws) THEN
    RAISE EXCEPTION 'kpuk:forbidden' USING ERRCODE='42501';
  END IF;
  IF p_purpose IS NULL OR p_purpose NOT IN ('marketing','one_to_one','transactional') THEN
    RAISE EXCEPTION 'kpuk:invalid_purpose' USING ERRCODE='22023';
  END IF;
  IF p_purpose<>'marketing' THEN RETURN jsonb_build_object('blocked', false); END IF;
  SELECT * INTO v_pref FROM app_private.kpuk_marketing_preferences x WHERE x.workspace_id=v_ws AND x.email=lower(btrim(p_email));
  IF NOT FOUND THEN RETURN jsonb_build_object('blocked', false); END IF;
  RETURN jsonb_build_object('blocked', true, 'state', v_pref.state, 'source', v_pref.source, 'since', v_pref.first_occurred_at,
    'unsubscribedAt', v_pref.unsubscribed_at);
END
$f$;

RESET ROLE;
SET LOCAL ROLE r72_owner;
REVOKE CREATE ON SCHEMA app_private FROM r72_kpuk_preference_definer;
RESET ROLE;

SET LOCAL ROLE r72_kpuk_preference_definer;
REVOKE ALL ON FUNCTION app_private.kpuk_preference_apply(uuid,bytea,integer,bigint,text,text,text,timestamptz),
  app_private.kpuk_marketing_blocked(text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app_private.kpuk_preference_apply(uuid,bytea,integer,bigint,text,text,text,timestamptz) TO r72_crm_command;
GRANT EXECUTE ON FUNCTION app_private.kpuk_marketing_blocked(text,text) TO r72_web, r72_crm_command;
RESET ROLE;
