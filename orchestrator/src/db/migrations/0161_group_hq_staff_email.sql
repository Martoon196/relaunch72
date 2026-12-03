-- 0161: one-to-one staff email through a brand's own approved email connection (Key Properties UK first). Additive:
-- 0160's rows, functions and grants are kept; two of its CHECKs are widened and new columns, one table and eight
-- functions are added, all owned by 0160's function-only role r72_ghq_staff_definer (SECURITY DEFINER, search_path pinned).
--
-- What changes:
--  * A business sender may now use transport 'postmark_connection' (email only): the brand's own connection from
--    "Connect email" (0155-0157). Binding a sender is owner/admin only (ghq_sender_bind) and stamps transport_since; a
--    message queued before the binding is never sent through it.
--  * Staff messages still enter only through 0160's ghq_message_queue (can_write, opt-outs, reply sender). This
--    migration adds the states after that: queued -> dispatching -> provider_accepted -> delivered, or failed, with
--    attempts, a lease, the provider's message id and a history (app_private.ghq_crm_message_events).
--  * ghq_email_dispatch_claim re-checks, under a row lock and immediately before each provider call: the workspace is
--    active, the sender is active and still bound, the person who queued it can still write in the brand, the contact
--    point is not opted out, suppressed, withdrawn, removed or archived (0160's ghq_point_blocked), the message is not
--    older than 72 hours and has had fewer than 5 attempts. A refusal fails the message with that reason.
--  * Exactly one sender at a time: the claim takes a lease; only the holder of the lease can settle it. A lease that
--    ran out without an answer means the provider may already have the message, so the next claim says 'reconcile':
--    the caller must look the message up at the provider before it sends again, and if a re-check now refuses the send
--    ('reconcile_only') it may look but never send.
-- Who did what stays apart: queued_by_user_id is the member of staff, app.contacts.owner_user_id the lead's owner, and
-- sender_id the business address the customer sees. No message is sent by this migration and no provider is called.
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='60s';

SET LOCAL ROLE r72_owner;

ALTER TABLE app_private.ghq_crm_senders
  DROP CONSTRAINT ghq_crm_senders_transport_check,
  ADD COLUMN transport_since timestamptz,
  ADD CONSTRAINT ghq_crm_senders_transport_check CHECK (transport IN ('test','postmark_connection')),
  ADD CONSTRAINT ghq_crm_senders_connection_email CHECK (transport='test' OR (channel='email' AND transport_since IS NOT NULL));

ALTER TABLE app_private.ghq_crm_messages
  DROP CONSTRAINT ghq_crm_messages_status_check,
  DROP CONSTRAINT ghq_crm_messages_check4,
  ADD COLUMN attempts integer NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 20),
  ADD COLUMN next_attempt_at timestamptz,
  ADD COLUMN lease_token uuid,
  ADD COLUMN lease_expires_at timestamptz,
  ADD COLUMN hold_reason text CHECK (hold_reason IS NULL OR hold_reason ~ '^[a-z_]{1,40}$'),
  ADD COLUMN failure_code text CHECK (failure_code IS NULL OR failure_code ~ '^[a-z_]{1,40}$'),
  ADD COLUMN provider_message_id text CHECK (provider_message_id IS NULL OR provider_message_id ~ '^[A-Za-z0-9._:-]{1,200}$'),
  ADD COLUMN accepted_at timestamptz,
  ADD COLUMN delivered_at timestamptz,
  ADD COLUMN delivery_checked_at timestamptz,
  ADD CONSTRAINT ghq_crm_messages_status_check
    CHECK (status IN ('queued','dispatching','provider_accepted','delivered','test_delivered','failed','received')),
  ADD CONSTRAINT ghq_crm_messages_settled CHECK ((status IN ('delivered','test_delivered','failed','received')) = (settled_at IS NOT NULL)),
  ADD CONSTRAINT ghq_crm_messages_lease CHECK ((status='dispatching') = (lease_token IS NOT NULL AND lease_expires_at IS NOT NULL)),
  ADD CONSTRAINT ghq_crm_messages_accepted
    CHECK (status NOT IN ('provider_accepted','delivered') OR (provider_message_id IS NOT NULL AND accepted_at IS NOT NULL)),
  ADD CONSTRAINT ghq_crm_messages_delivered CHECK (status<>'delivered' OR delivered_at IS NOT NULL),
  ADD CONSTRAINT ghq_crm_messages_dispatch_outbound CHECK (direction='outbound' OR (attempts=0 AND provider_message_id IS NULL));
CREATE UNIQUE INDEX ghq_crm_messages_provider ON app_private.ghq_crm_messages(workspace_id, provider_message_id)
  WHERE provider_message_id IS NOT NULL;
CREATE INDEX ghq_crm_messages_dispatch ON app_private.ghq_crm_messages(workspace_id, status, created_at)
  WHERE status IN ('queued','dispatching','provider_accepted');

CREATE TABLE app_private.ghq_crm_message_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL,
  message_id uuid NOT NULL,
  attempt integer NOT NULL CHECK (attempt BETWEEN 0 AND 20),
  kind text NOT NULL CHECK (kind IN ('claimed','held','provider_accepted','reconciled','retry_scheduled','outcome_unknown',
    'failed','delivered','bounced')),
  code text CHECK (code IS NULL OR code ~ '^[a-z_]{1,40}$'),
  detail text CHECK (detail IS NULL OR length(detail) BETWEEN 1 AND 500),
  at timestamptz NOT NULL DEFAULT clock_timestamp(),
  FOREIGN KEY (workspace_id, message_id) REFERENCES app_private.ghq_crm_messages(workspace_id,id) ON DELETE CASCADE
);
CREATE INDEX ghq_crm_message_events_message ON app_private.ghq_crm_message_events(workspace_id, message_id, at, id);
ALTER TABLE app_private.ghq_crm_message_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE app_private.ghq_crm_message_events FORCE ROW LEVEL SECURITY;
REVOKE ALL ON app_private.ghq_crm_message_events FROM PUBLIC;
CREATE POLICY ghq_crm_message_events_definer ON app_private.ghq_crm_message_events TO r72_ghq_staff_definer USING (true) WITH CHECK (true);
CREATE POLICY ghq_crm_message_events_owner_all ON app_private.ghq_crm_message_events FOR ALL TO r72_owner USING (true) WITH CHECK (true);
GRANT SELECT, INSERT ON app_private.ghq_crm_message_events TO r72_ghq_staff_definer;
GRANT UPDATE (transport, transport_since) ON app_private.ghq_crm_senders TO r72_ghq_staff_definer;
GRANT UPDATE (attempts, next_attempt_at, lease_token, lease_expires_at, hold_reason, failure_code, provider_message_id, accepted_at,
  delivered_at, delivery_checked_at) ON app_private.ghq_crm_messages TO r72_ghq_staff_definer;
GRANT CREATE ON SCHEMA app_private TO r72_ghq_staff_definer;
RESET ROLE;

SET LOCAL ROLE r72_ghq_staff_definer;

-- Owner/admin: send this email sender through the brand's own connection ('postmark_connection'), or back to 'test'.
-- Whether the connection is verified, approved and live is decided at every send by the sender-protection rules, not here.
CREATE FUNCTION app_private.ghq_sender_bind(p_sender_id uuid, p_transport text)
RETURNS text
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $f$
DECLARE v_ws uuid := app_private.current_workspace_id(); v_caller uuid := app_private.current_user_id();
  v_sender app_private.ghq_crm_senders%ROWTYPE;
BEGIN
  IF v_ws IS NULL OR v_caller IS NULL OR NOT app_private.can_manage_workspace(v_caller, v_ws) THEN
    RAISE EXCEPTION 'ghq:forbidden' USING ERRCODE='42501';
  END IF;
  IF p_transport IS NULL OR p_transport NOT IN ('test','postmark_connection') THEN RAISE EXCEPTION 'ghq:invalid_request' USING ERRCODE='22023'; END IF;
  SELECT * INTO v_sender FROM app_private.ghq_crm_senders s WHERE s.workspace_id=v_ws AND s.id=p_sender_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'ghq:not_found' USING ERRCODE='P0002'; END IF;
  IF p_transport='postmark_connection' AND v_sender.channel<>'email' THEN RAISE EXCEPTION 'ghq:invalid_sender' USING ERRCODE='22023'; END IF;
  IF v_sender.transport=p_transport THEN RETURN p_transport; END IF;
  UPDATE app_private.ghq_crm_senders s SET transport=p_transport, transport_since=clock_timestamp(), updated_by_user_id=v_caller,
    updated_at=statement_timestamp()
  WHERE s.workspace_id=v_ws AND s.id=p_sender_id;
  RETURN p_transport;
END
$f$;

-- One dispatch attempt for one message, under a row lock. Every re-check runs here, immediately before the provider call.
-- outcome: 'send' (go), 'reconcile' (look the message up at the provider first; send only if it is not there),
-- 'reconcile_only' (look it up, never send: block_code says why), 'failed' (refused now: block_code), or nothing to do:
-- 'not_found', 'not_email' (a test sender), 'done' (already settled or accepted), 'not_due' (waiting), 'busy' (leased).
CREATE FUNCTION app_private.ghq_email_dispatch_claim(p_message_id uuid, p_lease_seconds integer)
RETURNS TABLE (outcome text, lease uuid, attempt_no integer, from_address text, from_label text, to_address text,
  mail_subject text, mail_body text, staff_user_id uuid, block_code text)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $f$
DECLARE
  v_ws uuid := app_private.current_workspace_id(); v_caller uuid := app_private.current_user_id();
  v_m app_private.ghq_crm_messages%ROWTYPE; v_s app_private.ghq_crm_senders%ROWTYPE; v_ws_status text;
  v_now timestamptz := clock_timestamp(); v_block text; v_reconcile boolean; v_lease uuid := gen_random_uuid();
BEGIN
  IF v_ws IS NULL OR (v_caller IS NOT NULL AND NOT app_private.can_write_workspace(v_caller, v_ws)) THEN
    RAISE EXCEPTION 'ghq:forbidden' USING ERRCODE='42501';
  END IF;
  IF p_message_id IS NULL OR p_lease_seconds IS NULL OR p_lease_seconds NOT BETWEEN 30 AND 900 THEN
    RAISE EXCEPTION 'ghq:invalid_request' USING ERRCODE='22023';
  END IF;
  SELECT * INTO v_m FROM app_private.ghq_crm_messages m
    WHERE m.workspace_id=v_ws AND m.id=p_message_id AND m.direction='outbound' FOR UPDATE;
  IF NOT FOUND THEN outcome := 'not_found'; RETURN NEXT; RETURN; END IF;
  SELECT * INTO v_s FROM app_private.ghq_crm_senders s WHERE s.workspace_id=v_ws AND s.id=v_m.sender_id;
  IF v_m.status NOT IN ('queued','dispatching') THEN outcome := 'done'; RETURN NEXT; RETURN; END IF;
  IF v_m.status='queued' AND v_m.next_attempt_at > v_now THEN outcome := 'not_due'; RETURN NEXT; RETURN; END IF;
  IF v_m.status='dispatching' AND v_m.lease_expires_at > v_now THEN outcome := 'busy'; RETURN NEXT; RETURN; END IF;
  -- A lease that ran out without an answer: the provider may already have this message. Never send before looking.
  v_reconcile := v_m.status='dispatching';
  IF v_s.transport<>'postmark_connection' AND NOT v_reconcile THEN
    IF v_m.created_at >= coalesce(v_s.transport_since, '-infinity'::timestamptz) THEN outcome := 'not_email'; RETURN NEXT; RETURN; END IF;
  END IF;
  SELECT w.status INTO v_ws_status FROM app.workspaces w WHERE w.id=v_ws;
  v_block := CASE
    WHEN v_ws_status IS DISTINCT FROM 'active' THEN 'workspace_inactive'
    WHEN v_s.status<>'active' THEN 'sender_unavailable'
    WHEN v_s.transport<>'postmark_connection' OR v_m.created_at < v_s.transport_since THEN 'sender_changed'
    WHEN v_s.channel<>'email' OR v_m.channel<>'email' THEN 'channel_mismatch'
    WHEN NOT app_private.can_write_workspace(v_m.queued_by_user_id, v_ws) THEN 'staff_access_revoked'
    WHEN v_m.attempts >= 5 THEN 'gave_up'
    WHEN v_m.created_at < v_now - interval '72 hours' THEN 'expired'
    ELSE app_private.ghq_point_blocked(v_m.contact_point_id, 'email') END;
  IF v_block IS NOT NULL AND NOT v_reconcile THEN
    UPDATE app_private.ghq_crm_messages m SET status='failed', failure_code=v_block, error=left('Not sent: '||v_block, 500),
      settled_at=v_now, next_attempt_at=NULL, hold_reason=NULL
    WHERE m.workspace_id=v_ws AND m.id=v_m.id;
    INSERT INTO app_private.ghq_crm_message_events(workspace_id,message_id,attempt,kind,code,detail)
      VALUES (v_ws, v_m.id, v_m.attempts, 'failed', v_block, 'Re-checked before sending and refused.');
    outcome := 'failed'; block_code := v_block; RETURN NEXT; RETURN;
  END IF;
  UPDATE app_private.ghq_crm_messages m SET status='dispatching', lease_token=v_lease,
    lease_expires_at=v_now + make_interval(secs => p_lease_seconds), attempts=least(m.attempts+1, 20), next_attempt_at=NULL, hold_reason=NULL
  WHERE m.workspace_id=v_ws AND m.id=v_m.id;
  -- History records what the provider said; a claim is written only when it must first look for an earlier attempt.
  IF v_reconcile THEN
    INSERT INTO app_private.ghq_crm_message_events(workspace_id,message_id,attempt,kind,code,detail)
      VALUES (v_ws, v_m.id, least(v_m.attempts+1, 20), 'claimed', 'reconcile', 'No answer was recorded for the last attempt: looking it up first.');
  END IF;
  outcome := CASE WHEN v_reconcile AND v_block IS NOT NULL THEN 'reconcile_only' WHEN v_reconcile THEN 'reconcile' ELSE 'send' END;
  lease := v_lease; attempt_no := least(v_m.attempts+1, 20); from_address := v_s.address; from_label := v_s.label;
  SELECT p.value INTO to_address FROM app.contact_points p WHERE p.workspace_id=v_ws AND p.id=v_m.contact_point_id;
  mail_subject := v_m.subject; mail_body := v_m.body; staff_user_id := v_m.queued_by_user_id; block_code := v_block;
  RETURN NEXT;
END
$f$;

-- What the provider said about one claimed attempt. Only the holder of the lease can settle it ('stale' otherwise).
--   accepted / reconciled: the provider has it (provider_accepted). rejected: it will never go (failed, p_code).
--   retry: it did not go; try again after p_wait_seconds (failed 'gave_up' after 5 attempts). held: the brand's sending
--   rules hold it (p_code); nothing was handed over, so the attempt is not counted. unknown: no answer; the lease is
--   kept for p_wait_seconds and the next claim must reconcile.
CREATE FUNCTION app_private.ghq_email_dispatch_settle(p_message_id uuid, p_lease uuid, p_result text, p_provider_message_id text,
  p_code text, p_detail text, p_wait_seconds integer)
RETURNS text
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $f$
DECLARE
  v_ws uuid := app_private.current_workspace_id(); v_caller uuid := app_private.current_user_id();
  v_m app_private.ghq_crm_messages%ROWTYPE; v_now timestamptz := clock_timestamp(); v_wait interval; v_last text;
BEGIN
  IF v_ws IS NULL OR (v_caller IS NOT NULL AND NOT app_private.can_write_workspace(v_caller, v_ws)) THEN
    RAISE EXCEPTION 'ghq:forbidden' USING ERRCODE='42501';
  END IF;
  IF p_message_id IS NULL OR p_lease IS NULL OR p_result IS NULL
     OR p_result NOT IN ('accepted','reconciled','rejected','retry','held','unknown')
     OR (p_result IN ('accepted','reconciled') AND (p_provider_message_id IS NULL OR p_provider_message_id !~ '^[A-Za-z0-9._:-]{1,200}$'))
     OR (p_result IN ('rejected','held') AND p_code IS NULL)
     OR (p_code IS NOT NULL AND p_code !~ '^[a-z_]{1,40}$')
     OR (p_result IN ('retry','held','unknown') AND (p_wait_seconds IS NULL OR p_wait_seconds NOT BETWEEN 30 AND 86400)) THEN
    RAISE EXCEPTION 'ghq:invalid_request' USING ERRCODE='22023';
  END IF;
  SELECT * INTO v_m FROM app_private.ghq_crm_messages m WHERE m.workspace_id=v_ws AND m.id=p_message_id FOR UPDATE;
  IF NOT FOUND OR v_m.status<>'dispatching' OR v_m.lease_token IS DISTINCT FROM p_lease THEN RETURN 'stale'; END IF;
  v_wait := make_interval(secs => coalesce(p_wait_seconds, 0));
  IF p_result IN ('accepted','reconciled') THEN
    UPDATE app_private.ghq_crm_messages m SET status='provider_accepted', provider_message_id=p_provider_message_id,
      transport_ref=p_provider_message_id, accepted_at=v_now, lease_token=NULL, lease_expires_at=NULL, error=NULL, hold_reason=NULL
    WHERE m.workspace_id=v_ws AND m.id=v_m.id;
    INSERT INTO app_private.ghq_crm_message_events(workspace_id,message_id,attempt,kind,detail)
      VALUES (v_ws, v_m.id, v_m.attempts, CASE p_result WHEN 'reconciled' THEN 'reconciled' ELSE 'provider_accepted' END, left(p_detail,500));
    RETURN 'provider_accepted';
  ELSIF p_result='rejected' OR (p_result='retry' AND v_m.attempts >= 5) THEN
    UPDATE app_private.ghq_crm_messages m SET status='failed', failure_code=CASE WHEN p_result='retry' THEN 'gave_up' ELSE p_code END,
      error=left(coalesce(p_detail, 'Not sent.'), 500), settled_at=v_now, lease_token=NULL, lease_expires_at=NULL
    WHERE m.workspace_id=v_ws AND m.id=v_m.id;
    INSERT INTO app_private.ghq_crm_message_events(workspace_id,message_id,attempt,kind,code,detail)
      VALUES (v_ws, v_m.id, v_m.attempts, 'failed', CASE WHEN p_result='retry' THEN 'gave_up' ELSE p_code END, left(p_detail,500));
    RETURN 'failed';
  ELSIF p_result='retry' THEN
    UPDATE app_private.ghq_crm_messages m SET status='queued', next_attempt_at=v_now + v_wait, error=left(p_detail,500),
      lease_token=NULL, lease_expires_at=NULL
    WHERE m.workspace_id=v_ws AND m.id=v_m.id;
    INSERT INTO app_private.ghq_crm_message_events(workspace_id,message_id,attempt,kind,code,detail)
      VALUES (v_ws, v_m.id, v_m.attempts, 'retry_scheduled', p_code, left(p_detail,500));
    RETURN 'queued';
  ELSIF p_result='held' THEN
    UPDATE app_private.ghq_crm_messages m SET status='queued', next_attempt_at=v_now + v_wait, hold_reason=p_code,
      attempts=greatest(m.attempts-1, 0), lease_token=NULL, lease_expires_at=NULL
    WHERE m.workspace_id=v_ws AND m.id=v_m.id;
    -- One history line per hold reason, not one per look.
    SELECT e.code INTO v_last FROM app_private.ghq_crm_message_events e WHERE e.workspace_id=v_ws AND e.message_id=v_m.id
      ORDER BY e.at DESC, e.id DESC LIMIT 1;
    IF v_last IS DISTINCT FROM p_code THEN
      INSERT INTO app_private.ghq_crm_message_events(workspace_id,message_id,attempt,kind,code,detail)
        VALUES (v_ws, v_m.id, greatest(v_m.attempts-1, 0), 'held', p_code, left(p_detail,500));
    END IF;
    RETURN 'queued';
  END IF;
  UPDATE app_private.ghq_crm_messages m SET lease_expires_at=v_now + v_wait, error=left(p_detail,500)
  WHERE m.workspace_id=v_ws AND m.id=v_m.id;
  INSERT INTO app_private.ghq_crm_message_events(workspace_id,message_id,attempt,kind,code,detail)
    VALUES (v_ws, v_m.id, v_m.attempts, 'outcome_unknown', p_code, left(p_detail,500));
  RETURN 'unknown';
END
$f$;

-- What the provider later reports for an accepted message: delivered, bounced, or still pending (checked now).
CREATE FUNCTION app_private.ghq_email_delivery_record(p_message_id uuid, p_result text, p_code text, p_detail text)
RETURNS text
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $f$
DECLARE
  v_ws uuid := app_private.current_workspace_id(); v_caller uuid := app_private.current_user_id();
  v_m app_private.ghq_crm_messages%ROWTYPE; v_now timestamptz := clock_timestamp();
BEGIN
  IF v_ws IS NULL OR (v_caller IS NOT NULL AND NOT app_private.can_write_workspace(v_caller, v_ws)) THEN
    RAISE EXCEPTION 'ghq:forbidden' USING ERRCODE='42501';
  END IF;
  IF p_message_id IS NULL OR p_result IS NULL OR p_result NOT IN ('delivered','bounced','pending')
     OR (p_code IS NOT NULL AND p_code !~ '^[a-z_]{1,40}$') THEN
    RAISE EXCEPTION 'ghq:invalid_request' USING ERRCODE='22023';
  END IF;
  SELECT * INTO v_m FROM app_private.ghq_crm_messages m WHERE m.workspace_id=v_ws AND m.id=p_message_id FOR UPDATE;
  IF NOT FOUND OR v_m.provider_message_id IS NULL THEN RETURN 'not_found'; END IF;
  IF p_result='pending' THEN
    UPDATE app_private.ghq_crm_messages m SET delivery_checked_at=v_now WHERE m.workspace_id=v_ws AND m.id=v_m.id;
    RETURN 'pending';
  ELSIF p_result='delivered' THEN
    IF v_m.status<>'provider_accepted' THEN RETURN 'unchanged'; END IF;
    UPDATE app_private.ghq_crm_messages m SET status='delivered', delivered_at=v_now, settled_at=v_now, delivery_checked_at=v_now
    WHERE m.workspace_id=v_ws AND m.id=v_m.id;
    INSERT INTO app_private.ghq_crm_message_events(workspace_id,message_id,attempt,kind,detail)
      VALUES (v_ws, v_m.id, v_m.attempts, 'delivered', left(p_detail,500));
    RETURN 'delivered';
  END IF;
  IF v_m.status NOT IN ('provider_accepted','delivered') THEN RETURN 'unchanged'; END IF;
  UPDATE app_private.ghq_crm_messages m SET status='failed', failure_code=coalesce(p_code,'bounced'),
    error=left(coalesce(p_detail,'Bounced.'), 500), settled_at=coalesce(m.settled_at, v_now), delivery_checked_at=v_now
  WHERE m.workspace_id=v_ws AND m.id=v_m.id;
  INSERT INTO app_private.ghq_crm_message_events(workspace_id,message_id,attempt,kind,code,detail)
    VALUES (v_ws, v_m.id, v_m.attempts, 'bounced', coalesce(p_code,'bounced'), left(p_detail,500));
  RETURN 'failed';
END
$f$;

-- The current workspace's staff emails that need a dispatcher now: due to send, a lease that ran out, or an accepted
-- message whose delivery has not been looked at for two minutes (for up to seven days).
CREATE FUNCTION app_private.ghq_email_due(p_limit integer)
RETURNS TABLE (message_id uuid, message_status text, provider_message_id text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $f$
  SELECT m.id, m.status, m.provider_message_id FROM app_private.ghq_crm_messages m
  JOIN app_private.ghq_crm_senders s ON s.workspace_id=m.workspace_id AND s.id=m.sender_id
  WHERE m.workspace_id=app_private.current_workspace_id() AND m.direction='outbound'
    AND ((m.status='queued' AND s.transport='postmark_connection' AND coalesce(m.next_attempt_at, m.created_at) <= clock_timestamp())
      OR (m.status='dispatching' AND m.lease_expires_at <= clock_timestamp())
      OR (m.status='provider_accepted' AND m.accepted_at > clock_timestamp() - interval '7 days'
          AND coalesce(m.delivery_checked_at, m.accepted_at) <= clock_timestamp() - interval '2 minutes'))
  ORDER BY coalesce(m.next_attempt_at, m.created_at), m.id
  LIMIT least(greatest(coalesce(p_limit, 25), 1), 100)
$f$;

-- Delivery detail and history for a contact's outbound staff messages, for the lead timeline (active members only).
CREATE FUNCTION app_private.ghq_message_deliveries(p_contact_id uuid)
RETURNS TABLE (message_id uuid, attempts integer, next_attempt_at timestamptz, hold_reason text, failure_code text,
  provider_message_id text, accepted_at timestamptz, delivered_at timestamptz, events jsonb)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $f$
  SELECT m.id, m.attempts, m.next_attempt_at, m.hold_reason, m.failure_code, m.provider_message_id, m.accepted_at, m.delivered_at,
    coalesce((SELECT jsonb_agg(jsonb_build_object('attempt',e.attempt,'kind',e.kind,'code',e.code,'detail',e.detail,'at',e.at)
        ORDER BY e.at, e.id)
      FROM app_private.ghq_crm_message_events e WHERE e.workspace_id=m.workspace_id AND e.message_id=m.id), '[]'::jsonb)
  FROM app_private.ghq_crm_messages m
  WHERE m.workspace_id=app_private.current_workspace_id() AND m.contact_id=p_contact_id AND m.direction='outbound'
    AND app_private.has_active_workspace_membership(app_private.current_user_id(), app_private.current_workspace_id())
  ORDER BY m.created_at DESC, m.id DESC LIMIT 100
$f$;

RESET ROLE;
SET LOCAL ROLE r72_owner;
REVOKE CREATE ON SCHEMA app_private FROM r72_ghq_staff_definer;
RESET ROLE;

SET LOCAL ROLE r72_ghq_staff_definer;
REVOKE ALL ON FUNCTION app_private.ghq_sender_bind(uuid,text), app_private.ghq_email_dispatch_claim(uuid,integer),
  app_private.ghq_email_dispatch_settle(uuid,uuid,text,text,text,text,integer),
  app_private.ghq_email_delivery_record(uuid,text,text,text), app_private.ghq_email_due(integer),
  app_private.ghq_message_deliveries(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app_private.ghq_message_deliveries(uuid) TO r72_web, r72_crm_command;
GRANT EXECUTE ON FUNCTION app_private.ghq_sender_bind(uuid,text), app_private.ghq_email_dispatch_claim(uuid,integer),
  app_private.ghq_email_dispatch_settle(uuid,uuid,text,text,text,text,integer),
  app_private.ghq_email_delivery_record(uuid,text,text,text), app_private.ghq_email_due(integer) TO r72_crm_command;
RESET ROLE;
