-- 0164: a customer's email reply to a staff email (0161) reaches the right lead's staff timeline. Additive on 0160-0163:
-- their files and rows are unchanged, no table of theirs gains or loses a column or a constraint, and no function of theirs
-- is replaced. One table and two functions are added, both owned by 0160's function-only role r72_ghq_staff_definer.
--
--  * Every staff email is sent with its own Message-ID header, <ghq-{message id}@{sender's domain}> (the message id is a
--    random UUID that only the recipient's copy of the email carries). A reply names it in In-Reply-To or References.
--  * The Postmark inbound webhook is the brand's own stored connection address (0157), authenticated by its source key and
--    secret: the workspace comes from that source, never from the email. ghq_email_inbound_record runs in that workspace's
--    worker context only.
--  * A reply is attached to a lead only when all of these hold, in the current workspace:
--      - a reference names an outbound staff email of this workspace that was handed to the provider, on the sender's own
--        domain;
--      - every such reference names the same contact (otherwise 'ambiguous');
--      - the reply was addressed to that email's business sender (To, Cc or the original recipient);
--      - the reply came from the very address that email was sent to;
--      - that contact detail and contact still exist and are not archived.
--    It then becomes an inbound message from the same sender and contact point (so a staff reply leaves from the sender the
--    customer wrote to, 0160) and a 'crm.message.received' activity on the lead, written by the webhook actor.
--  * Anything else is kept, unattached, with the reason ('no_reference', 'unknown_reference', 'ambiguous',
--    'recipient_mismatch', 'sender_mismatch', 'contact_unavailable'), for the owner to review in the inbox. Nothing is
--    attached by a guess: not by the sender's address alone, nor by the subject.
--  * Each provider inbound message is recorded once per workspace (its provider id, and its own Message-ID header when it
--    has one). A retried delivery is answered 'replayed' with what the first one did, and writes nothing.
--  * Only a manager of the workspace lists the replies (ghq_email_inbound). Nothing here sends anything.
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='60s';

SET LOCAL ROLE r72_owner;

CREATE TABLE app_private.ghq_crm_inbound_emails (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES app.workspaces(id) ON DELETE CASCADE,
  provider_inbound_id text NOT NULL CHECK (provider_inbound_id ~ '^[A-Za-z0-9._:-]{1,200}$'),
  rfc_message_id text CHECK (rfc_message_id IS NULL OR length(rfc_message_id) BETWEEN 3 AND 998),
  payload_hash bytea NOT NULL CHECK (octet_length(payload_hash)=32),
  from_address text NOT NULL CHECK (length(from_address) BETWEEN 3 AND 320 AND from_address=lower(btrim(from_address))),
  from_name text CHECK (from_name IS NULL OR length(from_name) BETWEEN 1 AND 200),
  recipients text[] NOT NULL CHECK (cardinality(recipients) <= 50),
  subject text CHECK (subject IS NULL OR length(subject) BETWEEN 1 AND 300),
  body text NOT NULL CHECK (length(body) BETWEEN 1 AND 10000),
  attachments integer NOT NULL DEFAULT 0 CHECK (attachments BETWEEN 0 AND 1000),
  refs text[] NOT NULL CHECK (cardinality(refs) <= 50),
  received_at timestamptz NOT NULL,
  outcome text NOT NULL CHECK (outcome IN ('matched','unmatched')),
  reason text CHECK (reason IS NULL OR reason IN ('no_reference','unknown_reference','ambiguous','recipient_mismatch',
    'sender_mismatch','contact_unavailable')),
  replied_message_id uuid,
  message_id uuid,
  contact_id uuid,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (workspace_id, provider_inbound_id),
  FOREIGN KEY (workspace_id, replied_message_id) REFERENCES app_private.ghq_crm_messages(workspace_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (workspace_id, message_id) REFERENCES app_private.ghq_crm_messages(workspace_id, id) ON DELETE RESTRICT,
  CHECK ((outcome='matched') = (reason IS NULL)),
  CHECK ((outcome='matched') = (message_id IS NOT NULL)),
  CHECK ((outcome='matched') = (contact_id IS NOT NULL)),
  CHECK (outcome='unmatched' OR replied_message_id IS NOT NULL)
);
CREATE UNIQUE INDEX ghq_crm_inbound_emails_rfc ON app_private.ghq_crm_inbound_emails(workspace_id, rfc_message_id)
  WHERE rfc_message_id IS NOT NULL;
CREATE INDEX ghq_crm_inbound_emails_outcome ON app_private.ghq_crm_inbound_emails(workspace_id, outcome, received_at DESC, id);
ALTER TABLE app_private.ghq_crm_inbound_emails ENABLE ROW LEVEL SECURITY;
ALTER TABLE app_private.ghq_crm_inbound_emails FORCE ROW LEVEL SECURITY;
REVOKE ALL ON app_private.ghq_crm_inbound_emails FROM PUBLIC;
CREATE POLICY ghq_crm_inbound_emails_definer ON app_private.ghq_crm_inbound_emails TO r72_ghq_staff_definer
  USING (workspace_id=app_private.current_workspace_id()) WITH CHECK (workspace_id=app_private.current_workspace_id());
CREATE POLICY ghq_crm_inbound_emails_owner_all ON app_private.ghq_crm_inbound_emails FOR ALL TO r72_owner USING (true) WITH CHECK (true);
-- A reply is written once and never changed or removed by the application.
GRANT SELECT, INSERT ON app_private.ghq_crm_inbound_emails TO r72_ghq_staff_definer;
GRANT CREATE ON SCHEMA app_private TO r72_ghq_staff_definer;
RESET ROLE;

SET LOCAL ROLE r72_ghq_staff_definer;

-- One reply the brand's own Postmark inbound webhook authenticated. Worker context of that connection's workspace only.
CREATE FUNCTION app_private.ghq_email_inbound_record(p_provider_inbound_id text, p_payload_hash bytea, p_rfc_message_id text,
  p_from text, p_from_name text, p_recipients text[], p_subject text, p_body text, p_attachments integer, p_refs text[],
  p_received_at timestamptz)
RETURNS TABLE (inbound_id uuid, outcome text, reason text, message_id uuid, contact_id uuid, replied_message_id uuid, replayed boolean)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $f$
DECLARE
  v_ws uuid := app_private.current_workspace_id(); v_caller uuid := app_private.current_user_id();
  v_existing app_private.ghq_crm_inbound_emails%ROWTYPE;
  v_from text := lower(btrim(coalesce(p_from,''))); v_rfc text := nullif(btrim(coalesce(p_rfc_message_id,'')),'');
  v_recipients text[]; v_refs text[]; v_body text := left(btrim(coalesce(p_body,'')), 10000);
  v_subject text := nullif(left(btrim(coalesce(p_subject,'')), 300), '');
  v_now timestamptz := clock_timestamp(); v_at timestamptz;
  v_named integer; v_contacts integer;
  v_m app_private.ghq_crm_messages%ROWTYPE; v_sender app_private.ghq_crm_senders%ROWTYPE;
  v_point_value text; v_point_ok boolean; v_contact_ok boolean;
  v_reason text; v_inbound uuid := gen_random_uuid(); v_message uuid; v_activity uuid;
BEGIN
  IF v_ws IS NULL OR v_caller IS NOT NULL THEN RAISE EXCEPTION 'ghq:forbidden' USING ERRCODE='42501'; END IF;
  IF p_provider_inbound_id IS NULL OR p_provider_inbound_id !~ '^[A-Za-z0-9._:-]{1,200}$' OR p_payload_hash IS NULL
     OR octet_length(p_payload_hash)<>32 OR length(v_from) NOT BETWEEN 3 AND 320 OR position('@' IN v_from)<2
     OR p_received_at IS NULL OR coalesce(cardinality(p_recipients),0) > 50 OR coalesce(cardinality(p_refs),0) > 50
     OR (v_rfc IS NOT NULL AND length(v_rfc) > 998) OR coalesce(p_attachments,0) NOT BETWEEN 0 AND 1000
     OR (p_from_name IS NOT NULL AND length(p_from_name) > 200) THEN
    RAISE EXCEPTION 'ghq:invalid_request' USING ERRCODE='22023';
  END IF;
  IF v_body = '' THEN v_body := '(This reply has no plain text. Open it in the mailbox to read it.)'; END IF;
  SELECT coalesce(array_agg(DISTINCT lower(btrim(r))) FILTER (WHERE btrim(r)<>''), '{}') INTO v_recipients FROM unnest(coalesce(p_recipients,'{}')) r;
  SELECT coalesce(array_agg(DISTINCT lower(btrim(r, ' <>'))) FILTER (WHERE btrim(r, ' <>')<>''), '{}') INTO v_refs FROM unnest(coalesce(p_refs,'{}')) r;
  v_at := least(p_received_at, v_now);

  -- The same provider message, or the same email under a new provider id, is recorded once: a retry writes nothing.
  PERFORM pg_advisory_xact_lock(hashtextextended('ghq.inbound:'||v_ws::text, 0));
  SELECT * INTO v_existing FROM app_private.ghq_crm_inbound_emails e
    WHERE e.workspace_id=v_ws AND (e.provider_inbound_id=p_provider_inbound_id OR (v_rfc IS NOT NULL AND e.rfc_message_id=v_rfc))
    ORDER BY e.created_at LIMIT 1;
  IF FOUND THEN
    RETURN QUERY SELECT v_existing.id, v_existing.outcome, v_existing.reason, v_existing.message_id, v_existing.contact_id,
      v_existing.replied_message_id, true;
    RETURN;
  END IF;

  -- The staff emails this reply names: ours (ghq-<uuid>@<sender domain>), of this workspace, handed to the provider.
  WITH named AS (
    SELECT (m[1])::uuid AS id, m[2] AS domain FROM unnest(v_refs) r,
      LATERAL regexp_match(r, '^ghq-([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})@([a-z0-9.-]{1,253})$') m
    WHERE m IS NOT NULL
  ), hit AS (
    SELECT o.id, o.contact_id FROM named n
    JOIN app_private.ghq_crm_messages o ON o.workspace_id=v_ws AND o.id=n.id AND o.direction='outbound' AND o.channel='email'
      AND (o.provider_message_id IS NOT NULL OR o.handover_attempt IS NOT NULL OR o.unconfirmed_since IS NOT NULL)
    JOIN app_private.ghq_crm_senders s ON s.workspace_id=o.workspace_id AND s.id=o.sender_id
      AND split_part(lower(s.address),'@',2)=n.domain
  )
  SELECT (SELECT count(*) FROM named), (SELECT count(DISTINCT h.contact_id) FROM hit h) INTO v_named, v_contacts;

  IF v_named = 0 THEN v_reason := 'no_reference';
  ELSIF v_contacts = 0 THEN v_reason := 'unknown_reference';
  ELSIF v_contacts > 1 THEN v_reason := 'ambiguous';
  ELSE
    -- The newest staff email it names; every named one is to the same contact.
    SELECT o.* INTO v_m FROM unnest(v_refs) r
      CROSS JOIN LATERAL regexp_match(r, '^ghq-([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})@([a-z0-9.-]{1,253})$') m
      JOIN app_private.ghq_crm_messages o ON o.workspace_id=v_ws AND o.id=(m[1])::uuid AND o.direction='outbound' AND o.channel='email'
        AND (o.provider_message_id IS NOT NULL OR o.handover_attempt IS NOT NULL OR o.unconfirmed_since IS NOT NULL)
      JOIN app_private.ghq_crm_senders s ON s.workspace_id=o.workspace_id AND s.id=o.sender_id AND split_part(lower(s.address),'@',2)=m[2]
      WHERE m IS NOT NULL
      ORDER BY o.created_at DESC, o.id DESC LIMIT 1;
    SELECT * INTO v_sender FROM app_private.ghq_crm_senders s WHERE s.workspace_id=v_ws AND s.id=v_m.sender_id;
    SELECT lower(btrim(p.value)), (p.deleted_at IS NULL AND p.kind='email') INTO v_point_value, v_point_ok
      FROM app.contact_points p WHERE p.workspace_id=v_ws AND p.id=v_m.contact_point_id AND p.contact_id=v_m.contact_id;
    SELECT (c.deleted_at IS NULL AND c.lifecycle_status<>'archived') INTO v_contact_ok
      FROM app.contacts c WHERE c.workspace_id=v_ws AND c.id=v_m.contact_id;
    IF NOT (lower(btrim(v_sender.address)) = ANY (v_recipients)) THEN v_reason := 'recipient_mismatch';
    ELSIF v_point_value IS DISTINCT FROM v_from THEN v_reason := 'sender_mismatch';
    ELSIF NOT coalesce(v_point_ok, false) OR NOT coalesce(v_contact_ok, false) THEN v_reason := 'contact_unavailable';
    END IF;
  END IF;

  IF v_reason IS NULL THEN
    v_message := gen_random_uuid(); v_activity := gen_random_uuid();
    INSERT INTO app.activities(id,workspace_id,contact_id,activity_type,channel,actor_kind,actor_user_id,subject,body,metadata,
        correlation_id,occurred_at,created_at)
      VALUES (v_activity, v_ws, v_m.contact_id, 'crm.message.received', 'email', 'webhook', NULL,
        left('Email reply received at '||v_sender.label, 500), v_body,
        jsonb_build_object('source','postmark_inbound','messageId',v_message,'inReplyToMessageId',v_m.id,'inboundId',v_inbound,
          'senderId',v_sender.id,'senderLabel',v_sender.label,'senderAddress',v_sender.address,'senderTransport',v_sender.transport,
          'contactPointId',v_m.contact_point_id,'subject',v_subject,'attachments',coalesce(p_attachments,0)),
        v_message::text, v_at, v_now);
    INSERT INTO app_private.ghq_crm_messages(id,workspace_id,contact_id,contact_point_id,sender_id,direction,channel,subject,body,
        status,transport_ref,activity_id,created_at,settled_at)
      VALUES (v_message, v_ws, v_m.contact_id, v_m.contact_point_id, v_sender.id, 'inbound', 'email', v_subject, v_body,
        'received', 'postmark-inbound:'||left(p_provider_inbound_id,180), v_activity, v_at, v_at);
  END IF;

  INSERT INTO app_private.ghq_crm_inbound_emails(id,workspace_id,provider_inbound_id,rfc_message_id,payload_hash,from_address,
      from_name,recipients,subject,body,attachments,refs,received_at,outcome,reason,replied_message_id,message_id,contact_id,created_at)
    VALUES (v_inbound, v_ws, p_provider_inbound_id, v_rfc, p_payload_hash, v_from, nullif(left(btrim(coalesce(p_from_name,'')),200),''),
      v_recipients, v_subject, v_body, coalesce(p_attachments,0), v_refs, v_at,
      CASE WHEN v_reason IS NULL THEN 'matched' ELSE 'unmatched' END, v_reason,
      CASE WHEN v_m.id IS NOT NULL THEN v_m.id END, v_message, CASE WHEN v_reason IS NULL THEN v_m.contact_id END, v_now);
  RETURN QUERY SELECT v_inbound, CASE WHEN v_reason IS NULL THEN 'matched' ELSE 'unmatched' END, v_reason, v_message,
    CASE WHEN v_reason IS NULL THEN v_m.contact_id END, v_m.id, false;
END
$f$;

-- The brand's email replies for its owner: 'unmatched' (kept for review) or 'matched' (on a lead), newest first.
CREATE FUNCTION app_private.ghq_email_inbound(p_outcome text, p_limit integer)
RETURNS TABLE (id uuid, outcome text, reason text, from_address text, from_name text, recipients text[], subject text, body text,
  attachments integer, received_at timestamptz, created_at timestamptz, contact_id uuid, message_id uuid,
  replied_message_id uuid, replied_contact_id uuid, replied_subject text, replied_at timestamptz, replied_by_user_id uuid,
  sender_label text, sender_address text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $f$
DECLARE v_ws uuid := app_private.current_workspace_id(); v_caller uuid := app_private.current_user_id();
BEGIN
  IF v_ws IS NULL OR v_caller IS NULL OR NOT app_private.can_manage_workspace(v_caller, v_ws) THEN
    RAISE EXCEPTION 'ghq:forbidden' USING ERRCODE='42501';
  END IF;
  IF p_outcome IS NULL OR p_outcome NOT IN ('matched','unmatched') THEN RAISE EXCEPTION 'ghq:invalid_request' USING ERRCODE='22023'; END IF;
  RETURN QUERY
  SELECT e.id, e.outcome, e.reason, e.from_address, e.from_name, e.recipients, e.subject, e.body, e.attachments, e.received_at,
    e.created_at, e.contact_id, e.message_id, e.replied_message_id, o.contact_id, o.subject, o.created_at, o.queued_by_user_id,
    s.label, s.address
  FROM app_private.ghq_crm_inbound_emails e
  LEFT JOIN app_private.ghq_crm_messages o ON o.workspace_id=e.workspace_id AND o.id=e.replied_message_id
  LEFT JOIN app_private.ghq_crm_senders s ON s.workspace_id=o.workspace_id AND s.id=o.sender_id
  WHERE e.workspace_id=v_ws AND e.outcome=p_outcome
  ORDER BY e.received_at DESC, e.id DESC
  LIMIT least(greatest(coalesce(p_limit,50),1),200);
END
$f$;

RESET ROLE;
SET LOCAL ROLE r72_owner;
REVOKE CREATE ON SCHEMA app_private FROM r72_ghq_staff_definer;
RESET ROLE;

SET LOCAL ROLE r72_ghq_staff_definer;
REVOKE ALL ON FUNCTION app_private.ghq_email_inbound_record(text,bytea,text,text,text,text[],text,text,integer,text[],timestamptz),
  app_private.ghq_email_inbound(text,integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app_private.ghq_email_inbound_record(text,bytea,text,text,text,text[],text,text,integer,text[],timestamptz),
  app_private.ghq_email_inbound(text,integer) TO r72_crm_command;
RESET ROLE;
