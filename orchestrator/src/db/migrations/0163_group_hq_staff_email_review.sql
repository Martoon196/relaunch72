-- 0163: the brand owner closes the review of a staff email the provider may have (0162's 'needs_review'). Additive on
-- 0160-0162: their files and rows are unchanged, no table of theirs gains or loses a column, and no 0161/0162 function is
-- replaced. One CHECK of 0161 is widened (a 'review_closed' history kind), one table and three functions are added, all
-- functions owned by 0160's function-only role r72_ghq_staff_definer.
--
--  * Closing a review never changes the message. It stays exactly as 0162 holds it: 'unconfirmed', never sent again by any
--    path, still looked up at the provider on 0162's schedule, and still settled by 0162's own lookups and bounce, delivery
--    and complaint records if the provider later answers. Closing records the owner's decision beside it: who (user and
--    name at the time), when, the outcome ('unconfirmed' is the only outcome: nothing here can say it was delivered) and
--    the reason, once per message, as a review row, a history line on the message and an activity on the lead timeline
--    written under the owner.
--  * Only a manager of the current workspace (can_manage_workspace) lists or closes reviews; only a message of the current
--    workspace that is held for review now can be closed ('review_not_open' once the provider has answered, or before
--    24 hours); a second close of the same message is 'review_closed'; the same command key replays, with another payload
--    or by another person it is 'request_conflict'.
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='60s';

SET LOCAL ROLE r72_owner;

CREATE TABLE app_private.ghq_crm_message_reviews (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES app.workspaces(id) ON DELETE CASCADE,
  message_id uuid NOT NULL,
  outcome text NOT NULL CHECK (outcome IN ('unconfirmed')),
  reason text NOT NULL CHECK (reason = btrim(reason) AND length(reason) BETWEEN 1 AND 2000),
  closed_by_user_id uuid NOT NULL,
  closed_by_name text NOT NULL CHECK (closed_by_name = btrim(closed_by_name) AND length(closed_by_name) BETWEEN 1 AND 200),
  message_status text NOT NULL CHECK (message_status ~ '^[a-z_]{1,40}$'),
  lookups integer NOT NULL CHECK (lookups BETWEEN 0 AND 1000),
  attempted_at timestamptz NOT NULL,
  activity_id uuid NOT NULL,
  command_key text NOT NULL CHECK (command_key ~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$'),
  payload_hash bytea NOT NULL CHECK (octet_length(payload_hash)=32),
  closed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (workspace_id, message_id),
  UNIQUE (workspace_id, command_key),
  FOREIGN KEY (workspace_id, message_id) REFERENCES app_private.ghq_crm_messages(workspace_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (workspace_id, activity_id) REFERENCES app.activities(workspace_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (closed_by_user_id) REFERENCES app.users(id) ON DELETE RESTRICT
);
ALTER TABLE app_private.ghq_crm_message_reviews ENABLE ROW LEVEL SECURITY;
ALTER TABLE app_private.ghq_crm_message_reviews FORCE ROW LEVEL SECURITY;
REVOKE ALL ON app_private.ghq_crm_message_reviews FROM PUBLIC;
CREATE POLICY ghq_crm_message_reviews_definer ON app_private.ghq_crm_message_reviews TO r72_ghq_staff_definer
  USING (workspace_id=app_private.current_workspace_id()) WITH CHECK (workspace_id=app_private.current_workspace_id());
CREATE POLICY ghq_crm_message_reviews_owner_all ON app_private.ghq_crm_message_reviews FOR ALL TO r72_owner USING (true) WITH CHECK (true);
-- A review is written once and never changed or removed by the application.
GRANT SELECT, INSERT ON app_private.ghq_crm_message_reviews TO r72_ghq_staff_definer;

ALTER TABLE app_private.ghq_crm_message_events
  DROP CONSTRAINT ghq_crm_message_events_kind_check,
  ADD CONSTRAINT ghq_crm_message_events_kind_check CHECK (kind IN ('claimed','held','provider_accepted','reconciled',
    'retry_scheduled','outcome_unknown','failed','delivered','bounced','looked_up','review_needed','complained','review_closed'));
GRANT CREATE ON SCHEMA app_private TO r72_ghq_staff_definer;
RESET ROLE;

SET LOCAL ROLE r72_ghq_staff_definer;

-- The owner closes the review of one held message. The message row is locked (so a lookup or bounce settling at the same
-- moment is either before, and the review is refused as no longer open, or after, and the review stands beside it) and
-- never updated here.
CREATE FUNCTION app_private.ghq_email_review_close(p_command_key text, p_payload_hash bytea, p_message_id uuid, p_outcome text,
  p_reason text, p_actor_name text, p_request_id text)
RETURNS TABLE (review_id uuid, activity_id uuid, closed_at timestamptz, message_status text, replayed boolean)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $f$
DECLARE
  v_ws uuid := app_private.current_workspace_id(); v_caller uuid := app_private.current_user_id();
  v_existing app_private.ghq_crm_message_reviews%ROWTYPE; v_m app_private.ghq_crm_messages%ROWTYPE;
  v_reason text := btrim(coalesce(p_reason,'')); v_name text := btrim(coalesce(p_actor_name,''));
  v_review uuid := gen_random_uuid(); v_activity uuid := gen_random_uuid(); v_at timestamptz := clock_timestamp();
BEGIN
  IF v_ws IS NULL OR v_caller IS NULL OR NOT app_private.can_manage_workspace(v_caller, v_ws) THEN
    RAISE EXCEPTION 'ghq:forbidden' USING ERRCODE='42501';
  END IF;
  IF p_command_key IS NULL OR p_command_key !~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$' OR octet_length(p_payload_hash) IS DISTINCT FROM 32
     OR p_message_id IS NULL OR p_outcome IS DISTINCT FROM 'unconfirmed' OR length(v_reason) NOT BETWEEN 1 AND 2000
     OR length(v_name) NOT BETWEEN 1 AND 200 THEN
    RAISE EXCEPTION 'ghq:invalid_request' USING ERRCODE='22023';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(v_ws::text||':ghq-review:'||p_command_key, 0));
  SELECT * INTO v_existing FROM app_private.ghq_crm_message_reviews r WHERE r.workspace_id=v_ws AND r.command_key=p_command_key;
  IF FOUND THEN
    IF v_existing.payload_hash<>p_payload_hash OR v_existing.closed_by_user_id<>v_caller THEN
      RAISE EXCEPTION 'ghq:request_conflict' USING ERRCODE='23505';
    END IF;
    SELECT m.status INTO message_status FROM app_private.ghq_crm_messages m WHERE m.workspace_id=v_ws AND m.id=v_existing.message_id;
    review_id := v_existing.id; activity_id := v_existing.activity_id; closed_at := v_existing.closed_at; replayed := true;
    RETURN NEXT; RETURN;
  END IF;
  SELECT * INTO v_m FROM app_private.ghq_crm_messages m
    WHERE m.workspace_id=v_ws AND m.id=p_message_id AND m.direction='outbound' AND m.channel='email' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'ghq:not_found' USING ERRCODE='P0002'; END IF;
  IF EXISTS (SELECT 1 FROM app_private.ghq_crm_message_reviews r WHERE r.workspace_id=v_ws AND r.message_id=v_m.id) THEN
    RAISE EXCEPTION 'ghq:review_closed' USING ERRCODE='22023';
  END IF;
  -- Held for review now: 0162 marked it, and the provider has not answered since (a lookup may be in flight).
  IF v_m.status NOT IN ('unconfirmed','dispatching') OR v_m.unconfirmed_since IS NULL OR v_m.hold_reason IS DISTINCT FROM 'needs_review' THEN
    RAISE EXCEPTION 'ghq:review_not_open' USING ERRCODE='22023';
  END IF;
  INSERT INTO app.activities(id,workspace_id,contact_id,activity_type,channel,actor_kind,actor_user_id,subject,body,metadata,
      request_id,correlation_id,occurred_at,created_at)
    VALUES (v_activity, v_ws, v_m.contact_id, 'crm.message.review_closed', 'email', 'user', v_caller,
      'Email review closed: unconfirmed', v_reason,
      jsonb_build_object('source','growth_hq_staff','messageId',v_m.id,'outcome',p_outcome,'reason',v_reason,'actorName',v_name,
        'messageStatus',v_m.status,'lookups',v_m.lookups,'unconfirmedSince',v_m.unconfirmed_since,'attemptedAt',
        coalesce(v_m.handover_at, v_m.unconfirmed_since),'queuedByUserId',v_m.queued_by_user_id),
      left(p_request_id,128), v_m.id::text, v_at, v_at);
  INSERT INTO app_private.ghq_crm_message_reviews(id,workspace_id,message_id,outcome,reason,closed_by_user_id,closed_by_name,
      message_status,lookups,attempted_at,activity_id,command_key,payload_hash,closed_at)
    VALUES (v_review, v_ws, v_m.id, p_outcome, v_reason, v_caller, v_name, v_m.status, v_m.lookups,
      coalesce(v_m.handover_at, v_m.unconfirmed_since), v_activity, p_command_key,
      p_payload_hash, v_at);
  INSERT INTO app_private.ghq_crm_message_events(workspace_id,message_id,attempt,kind,code,detail)
    VALUES (v_ws, v_m.id, v_m.attempts, 'review_closed', p_outcome,
      left('Review closed as unconfirmed by '||v_name||'. Still never sent again; still looked up at the provider.', 500));
  review_id := v_review; activity_id := v_activity; closed_at := v_at; message_status := v_m.status; replayed := false;
  RETURN NEXT;
END
$f$;

-- The owner's review list for the current workspace: 'open' (held for review, not closed) or 'closed' (closed reviews,
-- with the message as it stands now, including anything the provider reported after the review). Managers only.
CREATE FUNCTION app_private.ghq_email_reviews(p_state text, p_limit integer)
RETURNS TABLE (message_id uuid, contact_id uuid, to_address text, sender_label text, sender_address text, queued_by_user_id uuid,
  activity_id uuid, subject text, queued_at timestamptz, attempted_at timestamptz, unconfirmed_since timestamptz, status text,
  hold_reason text, failure_code text, attempts integer, lookups integer, next_lookup_at timestamptz, provider_message_id text,
  accepted_at timestamptz, delivered_at timestamptz, settled_at timestamptz, events jsonb, review jsonb)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $f$
DECLARE
  v_ws uuid := app_private.current_workspace_id(); v_caller uuid := app_private.current_user_id();
BEGIN
  IF v_ws IS NULL OR v_caller IS NULL OR NOT app_private.can_manage_workspace(v_caller, v_ws) THEN
    RAISE EXCEPTION 'ghq:forbidden' USING ERRCODE='42501';
  END IF;
  IF p_state IS NULL OR p_state NOT IN ('open','closed') THEN RAISE EXCEPTION 'ghq:invalid_request' USING ERRCODE='22023'; END IF;
  RETURN QUERY
  SELECT m.id, m.contact_id, p.value, s.label, s.address, m.queued_by_user_id, m.activity_id, m.subject, m.created_at,
    coalesce(m.handover_at, m.unconfirmed_since, (r.review->>'attemptedAt')::timestamptz), m.unconfirmed_since, m.status,
    m.hold_reason, m.failure_code, m.attempts, m.lookups, m.next_attempt_at, m.provider_message_id, m.accepted_at, m.delivered_at,
    m.settled_at,
    coalesce((SELECT jsonb_agg(jsonb_build_object('attempt',e.attempt,'kind',e.kind,'code',e.code,'detail',e.detail,'at',e.at)
        ORDER BY e.at, e.id)
      FROM app_private.ghq_crm_message_events e WHERE e.workspace_id=m.workspace_id AND e.message_id=m.id), '[]'::jsonb),
    r.review
  FROM app_private.ghq_crm_messages m
  JOIN app_private.ghq_crm_senders s ON s.workspace_id=m.workspace_id AND s.id=m.sender_id
  LEFT JOIN app.contact_points p ON p.workspace_id=m.workspace_id AND p.id=m.contact_point_id
  LEFT JOIN LATERAL (SELECT jsonb_build_object('id',x.id,'outcome',x.outcome,'reason',x.reason,'closedByUserId',x.closed_by_user_id,
      'closedByName',x.closed_by_name,'closedAt',x.closed_at,'messageStatus',x.message_status,'lookups',x.lookups,
      'activityId',x.activity_id,'attemptedAt',x.attempted_at) AS review
    FROM app_private.ghq_crm_message_reviews x WHERE x.workspace_id=m.workspace_id AND x.message_id=m.id) r ON true
  WHERE m.workspace_id=v_ws AND m.direction='outbound' AND m.channel='email'
    AND CASE p_state
      WHEN 'open' THEN r.review IS NULL AND m.status IN ('unconfirmed','dispatching') AND m.unconfirmed_since IS NOT NULL
        AND m.hold_reason='needs_review'
      ELSE r.review IS NOT NULL END
  ORDER BY CASE WHEN p_state='open' THEN m.unconfirmed_since END, (r.review->>'closedAt') DESC NULLS LAST, m.id
  LIMIT least(greatest(coalesce(p_limit, 50), 1), 200);
END
$f$;

-- Closed reviews of one contact's staff emails, for the lead timeline (active members of the workspace only).
CREATE FUNCTION app_private.ghq_message_reviews(p_contact_id uuid)
RETURNS TABLE (message_id uuid, outcome text, reason text, closed_by_user_id uuid, closed_by_name text, closed_at timestamptz,
  activity_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $f$
  SELECT r.message_id, r.outcome, r.reason, r.closed_by_user_id, r.closed_by_name, r.closed_at, r.activity_id
  FROM app_private.ghq_crm_message_reviews r
  JOIN app_private.ghq_crm_messages m ON m.workspace_id=r.workspace_id AND m.id=r.message_id
  WHERE r.workspace_id=app_private.current_workspace_id() AND m.contact_id=p_contact_id
    AND app_private.has_active_workspace_membership(app_private.current_user_id(), app_private.current_workspace_id())
  ORDER BY r.closed_at DESC, r.id DESC LIMIT 100
$f$;

RESET ROLE;
SET LOCAL ROLE r72_owner;
REVOKE CREATE ON SCHEMA app_private FROM r72_ghq_staff_definer;
RESET ROLE;

SET LOCAL ROLE r72_ghq_staff_definer;
REVOKE ALL ON FUNCTION app_private.ghq_email_review_close(text,bytea,uuid,text,text,text,text),
  app_private.ghq_email_reviews(text,integer), app_private.ghq_message_reviews(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app_private.ghq_email_review_close(text,bytea,uuid,text,text,text,text),
  app_private.ghq_email_reviews(text,integer) TO r72_crm_command;
GRANT EXECUTE ON FUNCTION app_private.ghq_message_reviews(uuid) TO r72_web, r72_crm_command;
RESET ROLE;
