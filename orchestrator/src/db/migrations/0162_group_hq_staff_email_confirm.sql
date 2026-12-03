-- 0162: staff email (0161) never re-sends a message the provider may already have, and a verified bounce from the
-- brand's own connection stops the next send. Additive on 0160 and 0161: their files and rows are unchanged; one CHECK
-- is widened, four columns and three history kinds are added, four 0161/0160 functions are replaced with the same
-- signatures (grants kept) and two are added, all owned by 0160's function-only role r72_ghq_staff_definer.
--
-- Ambiguous outcomes:
--  * Immediately before the provider call the dispatcher records the handover (ghq_email_dispatch_handover), in its own
--    transaction. A lease that runs out WITHOUT a handover means the provider was never called: the message is
--    re-checked and sent as before. A lease that runs out AFTER a handover, or a settle of 'unknown', means the provider
--    may already have it.
--  * Such a message becomes 'unconfirmed'. It is never sent again by any path. The dispatcher only looks it up at the
--    provider (claim outcome 'confirm'). An empty search is not evidence that it was not sent (the provider's search
--    can lag): 'not_found' keeps it unconfirmed and looks again after 2, 5, 15, 30 and 60 minutes, then every 3 hours.
--    After 24 hours it is held for review (hold_reason 'needs_review', shown to staff) and still looked up every
--    6 hours for 7 days. Found: provider_accepted, exactly as if the answer had arrived.
-- Bounces:
--  * ghq_email_bounce_record takes one authenticated provider event for the CURRENT workspace (the webhook's source
--    decides it, worker context only). It acts only when the event names a message of this workspace that was handed
--    to the provider, the provider's message id matches, and the bounced address is the message's own recipient.
--    Anything else ('not_found', 'mismatch') changes nothing. A hard bounce, spam complaint or provider unsubscribe
--    then writes a purpose-free email suppression (app.communication_suppression_events, source ghq.postmark.bounce)
--    for every live email point of this workspace with that address, which 0160's ghq_point_blocked already reads at
--    queue time and at every claim. A hard bounce now reads 'email_bounced' there instead of 'opted_out'.
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='60s';

SET LOCAL ROLE r72_owner;

ALTER TABLE app_private.ghq_crm_messages
  DROP CONSTRAINT ghq_crm_messages_status_check,
  ADD COLUMN handover_attempt integer CHECK (handover_attempt IS NULL OR handover_attempt BETWEEN 1 AND 20),
  ADD COLUMN handover_at timestamptz,
  ADD COLUMN unconfirmed_since timestamptz,
  ADD COLUMN lookups integer NOT NULL DEFAULT 0 CHECK (lookups BETWEEN 0 AND 1000),
  ADD CONSTRAINT ghq_crm_messages_status_check
    CHECK (status IN ('queued','dispatching','unconfirmed','provider_accepted','delivered','test_delivered','failed','received')),
  ADD CONSTRAINT ghq_crm_messages_handover CHECK ((handover_attempt IS NULL) = (handover_at IS NULL)),
  ADD CONSTRAINT ghq_crm_messages_unconfirmed CHECK (status<>'unconfirmed' OR unconfirmed_since IS NOT NULL);
CREATE INDEX ghq_crm_messages_unconfirmed_due ON app_private.ghq_crm_messages(workspace_id, next_attempt_at)
  WHERE status='unconfirmed';

ALTER TABLE app_private.ghq_crm_message_events
  DROP CONSTRAINT ghq_crm_message_events_kind_check,
  ADD CONSTRAINT ghq_crm_message_events_kind_check CHECK (kind IN ('claimed','held','provider_accepted','reconciled',
    'retry_scheduled','outcome_unknown','failed','delivered','bounced','looked_up','review_needed','complained'));

GRANT UPDATE (handover_attempt, handover_at, unconfirmed_since, lookups, status, settled_at, error, transport_ref)
  ON app_private.ghq_crm_messages TO r72_ghq_staff_definer;
-- The bounce stop: email only, purpose-free, this workspace, this source, a webhook actor, three reasons. Nothing else.
GRANT INSERT ON app.communication_suppression_events TO r72_ghq_staff_definer;
CREATE POLICY ghq_staff_bounce_suppression ON app.communication_suppression_events FOR INSERT TO r72_ghq_staff_definer
  WITH CHECK (workspace_id=app_private.current_workspace_id() AND channel='email' AND state='suppressed' AND purpose IS NULL
    AND source='ghq.postmark.bounce' AND actor_kind='webhook' AND actor_user_id IS NULL
    AND reason IN ('hard_bounce','spam_complaint','recipient_unsubscribe'));
GRANT CREATE ON SCHEMA app_private TO r72_ghq_staff_definer;
RESET ROLE;

SET LOCAL ROLE r72_ghq_staff_definer;

-- 0160's check, with a hard bounce named as such ('email_bounced'); every other answer is unchanged.
CREATE OR REPLACE FUNCTION app_private.ghq_point_blocked(p_point_id uuid, p_channel text)
RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $f$
  SELECT CASE
    WHEN p.id IS NULL OR p.deleted_at IS NOT NULL THEN 'point_removed'
    WHEN c.id IS NULL OR c.deleted_at IS NOT NULL OR c.lifecycle_status='archived' THEN 'contact_archived'
    WHEN NOT ((p_channel='email' AND p.kind='email') OR (p_channel='sms' AND p.kind='phone')
              OR (p_channel='whatsapp' AND p.kind IN ('whatsapp','phone'))) THEN 'channel_mismatch'
    WHEN p.consent_status='opted_out' THEN 'opted_out'
    WHEN p_channel='email' AND EXISTS (SELECT 1 FROM (SELECT DISTINCT ON (coalesce(s.purpose,'')) s.state, s.reason
        FROM app.communication_suppression_events s
        WHERE s.workspace_id=p.workspace_id AND s.contact_point_id=p.id AND s.channel=p_channel
        ORDER BY coalesce(s.purpose,''), s.occurred_at DESC, s.recorded_at DESC, s.id DESC) latest
      WHERE latest.state='suppressed' AND latest.reason='hard_bounce') THEN 'email_bounced'
    WHEN EXISTS (SELECT 1 FROM (SELECT DISTINCT ON (coalesce(s.purpose,'')) s.state FROM app.communication_suppression_events s
        WHERE s.workspace_id=p.workspace_id AND s.contact_point_id=p.id AND s.channel=p_channel
        ORDER BY coalesce(s.purpose,''), s.occurred_at DESC, s.recorded_at DESC, s.id DESC) latest
      WHERE latest.state='suppressed') THEN 'opted_out'
    WHEN EXISTS (SELECT 1 FROM (SELECT DISTINCT ON (e.purpose) e.state FROM app.communication_consent_events e
        WHERE e.workspace_id=p.workspace_id AND e.contact_point_id=p.id AND e.channel=p_channel
        ORDER BY e.purpose, e.occurred_at DESC, e.recorded_at DESC, e.id DESC) latest
      WHERE latest.state IN ('denied','withdrawn')) THEN 'permission_withdrawn'
  END
  FROM (SELECT 1) one
  LEFT JOIN app.contact_points p ON p.workspace_id=app_private.current_workspace_id() AND p.id=p_point_id
  LEFT JOIN app.contacts c ON c.workspace_id=p.workspace_id AND c.id=p.contact_id
$f$;

-- One dispatch attempt, under a row lock. outcome:
--   'send'     nothing of this message can be at the provider: every re-check passed, go (after the handover).
--   'confirm'  the provider may already have it: look it up, NEVER send. attempt_no is the attempt that was handed over.
--   'failed'   refused now (block_code); or nothing to do: 'not_found', 'not_email', 'done', 'not_due', 'busy'.
-- 0161's 'reconcile' and 'reconcile_only' are no longer answered.
CREATE OR REPLACE FUNCTION app_private.ghq_email_dispatch_claim(p_message_id uuid, p_lease_seconds integer)
RETURNS TABLE (outcome text, lease uuid, attempt_no integer, from_address text, from_label text, to_address text,
  mail_subject text, mail_body text, staff_user_id uuid, block_code text)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $f$
DECLARE
  v_ws uuid := app_private.current_workspace_id(); v_caller uuid := app_private.current_user_id();
  v_m app_private.ghq_crm_messages%ROWTYPE; v_s app_private.ghq_crm_senders%ROWTYPE; v_ws_status text;
  v_now timestamptz := clock_timestamp(); v_block text; v_lease uuid := gen_random_uuid();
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
  IF v_m.status NOT IN ('queued','dispatching','unconfirmed') THEN outcome := 'done'; RETURN NEXT; RETURN; END IF;
  IF v_m.status='unconfirmed' AND (v_m.next_attempt_at IS NULL OR v_m.next_attempt_at > v_now) THEN outcome := 'not_due'; RETURN NEXT; RETURN; END IF;
  IF v_m.status='queued' AND v_m.next_attempt_at > v_now THEN outcome := 'not_due'; RETURN NEXT; RETURN; END IF;
  IF v_m.status='dispatching' AND v_m.lease_expires_at > v_now THEN outcome := 'busy'; RETURN NEXT; RETURN; END IF;

  -- The provider may already have it: unconfirmed, a lookup whose lease ran out, or a lease that ran out after the handover.
  IF v_m.status='unconfirmed' OR v_m.unconfirmed_since IS NOT NULL OR v_m.handover_attempt IS NOT NULL THEN
    UPDATE app_private.ghq_crm_messages m SET status='dispatching', lease_token=v_lease,
      lease_expires_at=v_now + make_interval(secs => p_lease_seconds), unconfirmed_since=coalesce(m.unconfirmed_since, v_now),
      next_attempt_at=NULL
    WHERE m.workspace_id=v_ws AND m.id=v_m.id;
    IF v_m.unconfirmed_since IS NULL THEN
      INSERT INTO app_private.ghq_crm_message_events(workspace_id,message_id,attempt,kind,code,detail)
        VALUES (v_ws, v_m.id, v_m.attempts, 'outcome_unknown', 'lease_expired',
          'Handed to the provider and no answer was recorded: it will only be looked up, never sent again.');
    END IF;
    outcome := 'confirm'; lease := v_lease; attempt_no := v_m.attempts; staff_user_id := v_m.queued_by_user_id;
    RETURN NEXT; RETURN;
  END IF;

  -- Queued, or a lease that ran out before any handover: the provider never had this message.
  IF v_s.transport<>'postmark_connection' AND v_m.created_at >= coalesce(v_s.transport_since, '-infinity'::timestamptz) THEN
    outcome := 'not_email'; RETURN NEXT; RETURN;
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
  IF v_block IS NOT NULL THEN
    UPDATE app_private.ghq_crm_messages m SET status='failed', failure_code=v_block, error=left('Not sent: '||v_block, 500),
      settled_at=v_now, next_attempt_at=NULL, hold_reason=NULL, lease_token=NULL, lease_expires_at=NULL
    WHERE m.workspace_id=v_ws AND m.id=v_m.id;
    INSERT INTO app_private.ghq_crm_message_events(workspace_id,message_id,attempt,kind,code,detail)
      VALUES (v_ws, v_m.id, v_m.attempts, 'failed', v_block, 'Re-checked before sending and refused.');
    outcome := 'failed'; block_code := v_block; RETURN NEXT; RETURN;
  END IF;
  UPDATE app_private.ghq_crm_messages m SET status='dispatching', lease_token=v_lease,
    lease_expires_at=v_now + make_interval(secs => p_lease_seconds), attempts=least(m.attempts+1, 20), next_attempt_at=NULL,
    hold_reason=NULL, handover_attempt=NULL, handover_at=NULL
  WHERE m.workspace_id=v_ws AND m.id=v_m.id;
  outcome := 'send'; lease := v_lease; attempt_no := least(v_m.attempts+1, 20); from_address := v_s.address; from_label := v_s.label;
  SELECT p.value INTO to_address FROM app.contact_points p WHERE p.workspace_id=v_ws AND p.id=v_m.contact_point_id;
  mail_subject := v_m.subject; mail_body := v_m.body; staff_user_id := v_m.queued_by_user_id;
  RETURN NEXT;
END
$f$;

-- Recorded, and committed, immediately before the provider is called for a 'send' claim. From here on the message is
-- never sent again unless the provider definitively answered that it did not take it. 'stale': do not call the provider.
CREATE FUNCTION app_private.ghq_email_dispatch_handover(p_message_id uuid, p_lease uuid)
RETURNS text
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $f$
DECLARE
  v_ws uuid := app_private.current_workspace_id(); v_caller uuid := app_private.current_user_id();
  v_m app_private.ghq_crm_messages%ROWTYPE; v_now timestamptz := clock_timestamp();
BEGIN
  IF v_ws IS NULL OR (v_caller IS NOT NULL AND NOT app_private.can_write_workspace(v_caller, v_ws)) THEN
    RAISE EXCEPTION 'ghq:forbidden' USING ERRCODE='42501';
  END IF;
  IF p_message_id IS NULL OR p_lease IS NULL THEN RAISE EXCEPTION 'ghq:invalid_request' USING ERRCODE='22023'; END IF;
  SELECT * INTO v_m FROM app_private.ghq_crm_messages m WHERE m.workspace_id=v_ws AND m.id=p_message_id FOR UPDATE;
  IF NOT FOUND OR v_m.status<>'dispatching' OR v_m.lease_token IS DISTINCT FROM p_lease OR v_m.lease_expires_at <= v_now
     OR v_m.unconfirmed_since IS NOT NULL OR v_m.attempts < 1 THEN
    RETURN 'stale';
  END IF;
  UPDATE app_private.ghq_crm_messages m SET handover_attempt=m.attempts, handover_at=v_now WHERE m.workspace_id=v_ws AND m.id=v_m.id;
  RETURN 'ok';
END
$f$;

-- What the provider said about one claimed attempt. Only the holder of the lease can settle it ('stale' otherwise).
--   accepted / reconciled: the provider has it (provider_accepted).
--   rejected: it will never go (failed, p_code). retry: it certainly did not go; again after p_wait_seconds
--   (failed 'gave_up' after 5 attempts). held: the brand's sending rules hold it (p_code); nothing was handed over.
--   unknown: handed over with no answer: unconfirmed, looked up after p_wait_seconds, never sent again.
--   not_found: a 'confirm' lookup found nothing yet (or could not ask, p_code): still unconfirmed, looked up again;
--   after 24 hours held for review ('needs_review').
-- A 'confirm' claim can only settle reconciled or not_found.
CREATE OR REPLACE FUNCTION app_private.ghq_email_dispatch_settle(p_message_id uuid, p_lease uuid, p_result text, p_provider_message_id text,
  p_code text, p_detail text, p_wait_seconds integer)
RETURNS text
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $f$
DECLARE
  v_ws uuid := app_private.current_workspace_id(); v_caller uuid := app_private.current_user_id();
  v_m app_private.ghq_crm_messages%ROWTYPE; v_now timestamptz := clock_timestamp(); v_wait interval; v_last_kind text; v_last_code text;
  v_lookups integer; v_age interval; v_review boolean; v_next timestamptz; v_code text;
BEGIN
  IF v_ws IS NULL OR (v_caller IS NOT NULL AND NOT app_private.can_write_workspace(v_caller, v_ws)) THEN
    RAISE EXCEPTION 'ghq:forbidden' USING ERRCODE='42501';
  END IF;
  IF p_message_id IS NULL OR p_lease IS NULL OR p_result IS NULL
     OR p_result NOT IN ('accepted','reconciled','rejected','retry','held','unknown','not_found')
     OR (p_result IN ('accepted','reconciled') AND (p_provider_message_id IS NULL OR p_provider_message_id !~ '^[A-Za-z0-9._:-]{1,200}$'))
     OR (p_result IN ('rejected','held') AND p_code IS NULL)
     OR (p_code IS NOT NULL AND p_code !~ '^[a-z_]{1,40}$')
     OR (p_result IN ('retry','held','unknown') AND (p_wait_seconds IS NULL OR p_wait_seconds NOT BETWEEN 30 AND 86400)) THEN
    RAISE EXCEPTION 'ghq:invalid_request' USING ERRCODE='22023';
  END IF;
  SELECT * INTO v_m FROM app_private.ghq_crm_messages m WHERE m.workspace_id=v_ws AND m.id=p_message_id FOR UPDATE;
  IF NOT FOUND OR v_m.status<>'dispatching' OR v_m.lease_token IS DISTINCT FROM p_lease THEN RETURN 'stale'; END IF;
  -- A message the provider may have is only ever found, or looked for again.
  IF v_m.unconfirmed_since IS NOT NULL AND p_result NOT IN ('reconciled','not_found') THEN
    RAISE EXCEPTION 'ghq:invalid_request' USING ERRCODE='22023';
  END IF;
  IF v_m.unconfirmed_since IS NULL AND p_result='not_found' THEN RAISE EXCEPTION 'ghq:invalid_request' USING ERRCODE='22023'; END IF;
  v_wait := make_interval(secs => coalesce(p_wait_seconds, 0));
  IF p_result IN ('accepted','reconciled') THEN
    UPDATE app_private.ghq_crm_messages m SET status='provider_accepted', provider_message_id=p_provider_message_id,
      transport_ref=p_provider_message_id, accepted_at=v_now, lease_token=NULL, lease_expires_at=NULL, error=NULL, hold_reason=NULL,
      next_attempt_at=NULL, handover_attempt=NULL, handover_at=NULL, unconfirmed_since=NULL
    WHERE m.workspace_id=v_ws AND m.id=v_m.id;
    INSERT INTO app_private.ghq_crm_message_events(workspace_id,message_id,attempt,kind,detail)
      VALUES (v_ws, v_m.id, v_m.attempts, CASE p_result WHEN 'reconciled' THEN 'reconciled' ELSE 'provider_accepted' END, left(p_detail,500));
    RETURN 'provider_accepted';
  ELSIF p_result='rejected' OR (p_result='retry' AND v_m.attempts >= 5) THEN
    UPDATE app_private.ghq_crm_messages m SET status='failed', failure_code=CASE WHEN p_result='retry' THEN 'gave_up' ELSE p_code END,
      error=left(coalesce(p_detail, 'Not sent.'), 500), settled_at=v_now, lease_token=NULL, lease_expires_at=NULL,
      handover_attempt=NULL, handover_at=NULL
    WHERE m.workspace_id=v_ws AND m.id=v_m.id;
    INSERT INTO app_private.ghq_crm_message_events(workspace_id,message_id,attempt,kind,code,detail)
      VALUES (v_ws, v_m.id, v_m.attempts, 'failed', CASE WHEN p_result='retry' THEN 'gave_up' ELSE p_code END, left(p_detail,500));
    RETURN 'failed';
  ELSIF p_result='retry' THEN
    UPDATE app_private.ghq_crm_messages m SET status='queued', next_attempt_at=v_now + v_wait, error=left(p_detail,500),
      lease_token=NULL, lease_expires_at=NULL, handover_attempt=NULL, handover_at=NULL
    WHERE m.workspace_id=v_ws AND m.id=v_m.id;
    INSERT INTO app_private.ghq_crm_message_events(workspace_id,message_id,attempt,kind,code,detail)
      VALUES (v_ws, v_m.id, v_m.attempts, 'retry_scheduled', p_code, left(p_detail,500));
    RETURN 'queued';
  ELSIF p_result='held' THEN
    UPDATE app_private.ghq_crm_messages m SET status='queued', next_attempt_at=v_now + v_wait, hold_reason=p_code,
      attempts=greatest(m.attempts-1, 0), lease_token=NULL, lease_expires_at=NULL, handover_attempt=NULL, handover_at=NULL
    WHERE m.workspace_id=v_ws AND m.id=v_m.id;
    -- One history line per hold reason, not one per look.
    SELECT e.code INTO v_last_code FROM app_private.ghq_crm_message_events e WHERE e.workspace_id=v_ws AND e.message_id=v_m.id
      ORDER BY e.at DESC, e.id DESC LIMIT 1;
    IF v_last_code IS DISTINCT FROM p_code THEN
      INSERT INTO app_private.ghq_crm_message_events(workspace_id,message_id,attempt,kind,code,detail)
        VALUES (v_ws, v_m.id, greatest(v_m.attempts-1, 0), 'held', p_code, left(p_detail,500));
    END IF;
    RETURN 'queued';
  ELSIF p_result='unknown' THEN
    -- Even without a recorded handover (an older dispatcher), an unknown answer is treated as "may have gone".
    UPDATE app_private.ghq_crm_messages m SET status='unconfirmed', unconfirmed_since=v_now, hold_reason='confirming',
      next_attempt_at=v_now + v_wait, lease_token=NULL, lease_expires_at=NULL, error=left(p_detail,500)
    WHERE m.workspace_id=v_ws AND m.id=v_m.id;
    INSERT INTO app_private.ghq_crm_message_events(workspace_id,message_id,attempt,kind,code,detail)
      VALUES (v_ws, v_m.id, v_m.attempts, 'outcome_unknown', p_code, left(p_detail,500));
    RETURN 'unconfirmed';
  END IF;
  -- not_found: still unconfirmed. Looked up again on a widening schedule; held for review after 24 hours; never sent.
  v_lookups := least(v_m.lookups + 1, 1000);
  v_age := v_now - v_m.unconfirmed_since;
  v_review := v_age >= interval '24 hours';
  v_next := CASE WHEN v_age >= interval '7 days' THEN NULL
    WHEN v_review THEN v_now + interval '6 hours'
    ELSE v_now + make_interval(secs => CASE v_lookups WHEN 1 THEN 120 WHEN 2 THEN 300 WHEN 3 THEN 900 WHEN 4 THEN 1800
      WHEN 5 THEN 3600 ELSE 10800 END) END;
  v_code := coalesce(p_code, 'not_found');
  UPDATE app_private.ghq_crm_messages m SET status='unconfirmed', lookups=v_lookups, next_attempt_at=v_next,
    hold_reason=CASE WHEN v_review THEN 'needs_review' ELSE 'confirming' END, lease_token=NULL, lease_expires_at=NULL,
    error=left(p_detail,500)
  WHERE m.workspace_id=v_ws AND m.id=v_m.id;
  SELECT e.kind, e.code INTO v_last_kind, v_last_code FROM app_private.ghq_crm_message_events e WHERE e.workspace_id=v_ws AND e.message_id=v_m.id
    ORDER BY e.at DESC, e.id DESC LIMIT 1;
  IF v_review AND v_m.hold_reason IS DISTINCT FROM 'needs_review' THEN
    INSERT INTO app_private.ghq_crm_message_events(workspace_id,message_id,attempt,kind,code,detail)
      VALUES (v_ws, v_m.id, v_m.attempts, 'review_needed', v_code,
        'Not confirmed by the provider after 24 hours. It may have been sent: check before sending it again.');
  ELSIF NOT v_review AND (v_last_kind IS DISTINCT FROM 'looked_up' OR v_last_code IS DISTINCT FROM v_code) THEN
    INSERT INTO app_private.ghq_crm_message_events(workspace_id,message_id,attempt,kind,code,detail)
      VALUES (v_ws, v_m.id, v_m.attempts, 'looked_up', v_code, left(p_detail,500));
  END IF;
  RETURN 'unconfirmed';
END
$f$;

-- 0161's due list, with unconfirmed messages whose next lookup is due.
CREATE OR REPLACE FUNCTION app_private.ghq_email_due(p_limit integer)
RETURNS TABLE (message_id uuid, message_status text, provider_message_id text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $f$
  SELECT m.id, m.status, m.provider_message_id FROM app_private.ghq_crm_messages m
  JOIN app_private.ghq_crm_senders s ON s.workspace_id=m.workspace_id AND s.id=m.sender_id
  WHERE m.workspace_id=app_private.current_workspace_id() AND m.direction='outbound'
    AND ((m.status='queued' AND s.transport='postmark_connection' AND coalesce(m.next_attempt_at, m.created_at) <= clock_timestamp())
      OR (m.status='dispatching' AND m.lease_expires_at <= clock_timestamp())
      OR (m.status='unconfirmed' AND m.next_attempt_at <= clock_timestamp())
      OR (m.status='provider_accepted' AND m.accepted_at > clock_timestamp() - interval '7 days'
          AND coalesce(m.delivery_checked_at, m.accepted_at) <= clock_timestamp() - interval '2 minutes'))
  ORDER BY coalesce(m.next_attempt_at, m.created_at), m.id
  LIMIT least(greatest(coalesce(p_limit, 25), 1), 100)
$f$;

-- One authenticated provider event (bounce, spam complaint, provider unsubscribe) for a staff email of the CURRENT
-- workspace, from the webhook (worker context only). Answers:
--   'recorded'  verified and applied; 'replayed' verified, already applied;
--   'not_found' no message of this workspace by that id was handed to the provider;
--   'mismatch'  the provider message id or the bounced address is not this message's own.
-- Only 'recorded' changes anything. A soft bounce fails the message but stops nobody.
CREATE FUNCTION app_private.ghq_email_bounce_record(p_message_id uuid, p_provider_message_id text, p_email text, p_kind text,
  p_event_id text, p_at timestamptz, p_detail text)
RETURNS text
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $f$
DECLARE
  v_ws uuid := app_private.current_workspace_id(); v_caller uuid := app_private.current_user_id();
  v_m app_private.ghq_crm_messages%ROWTYPE; v_value text; v_now timestamptz := clock_timestamp();
  v_changed integer := 0; v_rows integer; v_at timestamptz;
BEGIN
  IF v_ws IS NULL OR v_caller IS NOT NULL THEN RAISE EXCEPTION 'ghq:forbidden' USING ERRCODE='42501'; END IF;
  IF p_message_id IS NULL OR p_kind IS NULL OR p_kind NOT IN ('hard_bounce','soft_bounce','spam_complaint','unsubscribed')
     OR p_event_id IS NULL OR p_event_id !~ '^[A-Za-z0-9:_-]{1,200}$' OR p_email IS NULL OR length(p_email) > 320 OR p_at IS NULL
     OR (p_provider_message_id IS NOT NULL AND p_provider_message_id !~ '^[A-Za-z0-9._:-]{1,200}$') THEN
    RAISE EXCEPTION 'ghq:invalid_request' USING ERRCODE='22023';
  END IF;
  SELECT * INTO v_m FROM app_private.ghq_crm_messages m
    WHERE m.workspace_id=v_ws AND m.id=p_message_id AND m.direction='outbound' AND m.channel='email' FOR UPDATE;
  -- Only a message that was handed to this workspace's provider can bounce there.
  IF NOT FOUND OR (v_m.provider_message_id IS NULL AND v_m.handover_attempt IS NULL AND v_m.unconfirmed_since IS NULL) THEN
    RETURN 'not_found';
  END IF;
  IF p_provider_message_id IS NULL OR (v_m.provider_message_id IS NOT NULL AND v_m.provider_message_id<>p_provider_message_id) THEN
    RETURN 'mismatch';
  END IF;
  IF v_m.provider_message_id IS NULL AND EXISTS (SELECT 1 FROM app_private.ghq_crm_messages o
      WHERE o.workspace_id=v_ws AND o.provider_message_id=p_provider_message_id) THEN
    RETURN 'mismatch';
  END IF;
  SELECT p.value INTO v_value FROM app.contact_points p WHERE p.workspace_id=v_ws AND p.id=v_m.contact_point_id;
  IF v_value IS NULL OR lower(btrim(v_value)) <> lower(btrim(p_email)) THEN RETURN 'mismatch'; END IF;
  v_at := least(p_at, v_now);

  IF p_kind IN ('hard_bounce','soft_bounce') THEN
    IF v_m.status<>'failed' OR v_m.failure_code IS DISTINCT FROM p_kind THEN
      UPDATE app_private.ghq_crm_messages m SET status='failed', failure_code=p_kind, error=left(coalesce(p_detail,'Bounced.'),500),
        settled_at=coalesce(m.settled_at, v_now), provider_message_id=p_provider_message_id, transport_ref=p_provider_message_id,
        accepted_at=coalesce(m.accepted_at, v_at), delivery_checked_at=v_now, lease_token=NULL, lease_expires_at=NULL,
        next_attempt_at=NULL, hold_reason=NULL, handover_attempt=NULL, handover_at=NULL, unconfirmed_since=NULL
      WHERE m.workspace_id=v_ws AND m.id=v_m.id;
      INSERT INTO app_private.ghq_crm_message_events(workspace_id,message_id,attempt,kind,code,detail)
        VALUES (v_ws, v_m.id, v_m.attempts, 'bounced', p_kind, left(coalesce(p_detail,'The receiving server refused it.'),500));
      v_changed := 1;
    END IF;
  ELSE
    -- A complaint or unsubscribe means the provider had it: an unconfirmed message is now known to be accepted.
    IF v_m.status IN ('dispatching','unconfirmed') THEN
      UPDATE app_private.ghq_crm_messages m SET status='provider_accepted', provider_message_id=p_provider_message_id,
        transport_ref=p_provider_message_id, accepted_at=v_at, lease_token=NULL, lease_expires_at=NULL, next_attempt_at=NULL,
        hold_reason=NULL, handover_attempt=NULL, handover_at=NULL, unconfirmed_since=NULL, error=NULL
      WHERE m.workspace_id=v_ws AND m.id=v_m.id;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM app_private.ghq_crm_message_events e WHERE e.workspace_id=v_ws AND e.message_id=v_m.id
        AND e.kind='complained' AND e.code=p_kind) THEN
      INSERT INTO app_private.ghq_crm_message_events(workspace_id,message_id,attempt,kind,code,detail)
        VALUES (v_ws, v_m.id, v_m.attempts, 'complained', p_kind, left(coalesce(p_detail,
          CASE p_kind WHEN 'spam_complaint' THEN 'The recipient reported it as spam.' ELSE 'The recipient unsubscribed at the provider.' END),500));
      v_changed := 1;
    END IF;
  END IF;

  IF p_kind IN ('hard_bounce','spam_complaint','unsubscribed') THEN
    INSERT INTO app.communication_suppression_events(workspace_id,contact_id,contact_point_id,channel,purpose,state,reason,source,
        source_event_id,actor_kind,evidence,endpoint_identity_sha256,occurred_at)
      SELECT v_ws, p.contact_id, p.id, 'email', NULL, 'suppressed',
        CASE p_kind WHEN 'unsubscribed' THEN 'recipient_unsubscribe' ELSE p_kind END, 'ghq.postmark.bounce', p_event_id, 'webhook',
        jsonb_build_object('messageId', v_m.id, 'providerMessageId', p_provider_message_id), decode(repeat('00',32),'hex'), v_at
      FROM app.contact_points p
      WHERE p.workspace_id=v_ws AND p.kind='email' AND p.deleted_at IS NULL AND lower(btrim(p.value))=lower(btrim(p_email))
      ORDER BY p.id LIMIT 50
    ON CONFLICT DO NOTHING;
    GET DIAGNOSTICS v_rows = ROW_COUNT;
    v_changed := v_changed + v_rows;
  END IF;
  RETURN CASE WHEN v_changed > 0 THEN 'recorded' ELSE 'replayed' END;
END
$f$;

RESET ROLE;
SET LOCAL ROLE r72_owner;
REVOKE CREATE ON SCHEMA app_private FROM r72_ghq_staff_definer;
RESET ROLE;

SET LOCAL ROLE r72_ghq_staff_definer;
REVOKE ALL ON FUNCTION app_private.ghq_email_dispatch_handover(uuid,uuid),
  app_private.ghq_email_bounce_record(uuid,text,text,text,text,timestamptz,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app_private.ghq_email_dispatch_handover(uuid,uuid),
  app_private.ghq_email_bounce_record(uuid,text,text,text,text,timestamptz,text) TO r72_crm_command;
RESET ROLE;
