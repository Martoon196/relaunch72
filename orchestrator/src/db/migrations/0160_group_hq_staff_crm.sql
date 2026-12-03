-- 0160: named staff in the Growth HQ CRM. Additive only: no existing row, table, policy or function is changed.
--
-- Until now the signed Group HQ CRM bridge ran every command as the brand's configured owner, so anything a member of
-- staff did would have been written under the owner's name. From this migration the bridge resolves the signed-in
-- Growth HQ person to their own app.users row and active app.workspace_memberships row for the brand, on the server,
-- for every read and write, and runs the command under that user id. The existing CRM row-level security
-- (can_write_workspace on contacts, contact points, opportunities, tasks and activities) then attributes and limits the
-- work exactly as it already does for portal users: a revoked or suspended membership is refused at once, and the
-- activities a person wrote keep their actor_user_id (the foreign key to the membership row is ON DELETE RESTRICT and a
-- revoked membership row is kept, never deleted).
--
-- What is added, all owned by the new function-only role r72_ghq_staff_definer (SECURITY DEFINER, search_path pinned):
--  * ghq_staff_actor(email, workspace): the canonical actor lookup. Returns a row only for an active user with an active
--    owner/admin/marketer/sales membership of an active workspace; nothing for anyone else.
--  * ghq_staff_members(): the members of the caller's current workspace, revoked ones included, so a timeline can name a
--    person who has left and staff can pick an assignee. E-mail addresses are returned to owners and admins only.
--  * ghq_staff_set_access(email, name, active): owner/admin only. Gives a person the 'sales' role in the current
--    workspace (creating their app.users row if needed, with no password, so it cannot sign in to the portal) or revokes
--    it. Never touches an owner or admin membership and never the caller's own.
--  * Business senders (app_private.ghq_crm_senders): the addresses customers see. Owners and admins add and disable
--    them; staff can only choose an active one. This release admits only transport 'test': no live provider is wired.
--  * Staff messages (app_private.ghq_crm_messages): every outbound message records who queued it (queued_by_user_id),
--    which business sender the customer sees (sender_id) and its delivery state, separately from the contact's owner.
--    A reply to an inbound message must use the sender that inbound message reached.
--  * ghq_point_blocked(): an existing opt-out (contact_points.consent_status), the latest suppression for the channel, a
--    denied or withdrawn permission for the channel, a removed point or an archived contact refuses a staff send. It is
--    evaluated inside the queue function, so no caller can skip it.
-- No message is sent by this migration and no provider is called.
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='60s';

DO $role$
BEGIN
  IF NOT EXISTS(SELECT 1 FROM pg_catalog.pg_roles WHERE rolname='r72_ghq_staff_definer') THEN
    CREATE ROLE r72_ghq_staff_definer NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
  END IF;
  IF NOT EXISTS(SELECT 1 FROM pg_catalog.pg_roles WHERE rolname='r72_ghq_staff_definer' AND NOT rolcanlogin AND NOT rolinherit
      AND NOT rolsuper AND NOT rolcreatedb AND NOT rolcreaterole AND NOT rolreplication AND NOT rolbypassrls)
    OR EXISTS(SELECT 1 FROM pg_catalog.pg_auth_members m JOIN pg_catalog.pg_roles r ON r.oid=m.member
      WHERE r.rolname='r72_ghq_staff_definer') THEN
    RAISE EXCEPTION 'Unsafe Group HQ staff function-owner attributes' USING ERRCODE='42501';
  END IF;
  IF EXISTS(SELECT 1 FROM pg_catalog.pg_auth_members m JOIN pg_catalog.pg_roles p ON p.oid=m.roleid
      JOIN pg_catalog.pg_roles c ON c.oid=m.member
    WHERE p.rolname='r72_ghq_staff_definer' AND c.rolname NOT IN ('r72_owner',current_user)) THEN
    RAISE EXCEPTION 'Runtime membership in Group HQ staff function owner denied' USING ERRCODE='42501';
  END IF;
  GRANT r72_ghq_staff_definer TO r72_owner;
END $role$;

-- The membership helpers belong to r72_security_definer.
SET LOCAL ROLE r72_security_definer;
GRANT EXECUTE ON FUNCTION app_private.has_active_workspace_membership(uuid,uuid), app_private.can_write_workspace(uuid,uuid),
  app_private.can_manage_workspace(uuid,uuid) TO r72_ghq_staff_definer;
RESET ROLE;

SET LOCAL ROLE r72_owner;
REVOKE ALL ON ALL TABLES IN SCHEMA app FROM r72_ghq_staff_definer;
REVOKE ALL ON ALL TABLES IN SCHEMA app_private FROM r72_ghq_staff_definer;
GRANT USAGE ON SCHEMA app, app_private TO r72_ghq_staff_definer;
GRANT EXECUTE ON FUNCTION app_private.current_workspace_id(), app_private.current_user_id() TO r72_ghq_staff_definer;

CREATE TABLE app_private.ghq_crm_senders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES app.workspaces(id) ON DELETE CASCADE,
  channel text NOT NULL CHECK (channel IN ('email','sms','whatsapp')),
  label text NOT NULL CHECK (label=btrim(label) AND length(label) BETWEEN 1 AND 120),
  address text NOT NULL CHECK (address=btrim(address) AND length(address) BETWEEN 3 AND 320),
  transport text NOT NULL DEFAULT 'test' CHECK (transport IN ('test')),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','disabled')),
  created_by_user_id uuid NOT NULL,
  updated_by_user_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  UNIQUE (workspace_id, id),
  UNIQUE (workspace_id, channel, address),
  FOREIGN KEY (workspace_id, created_by_user_id) REFERENCES app.workspace_memberships(workspace_id,user_id) ON DELETE RESTRICT,
  FOREIGN KEY (workspace_id, updated_by_user_id) REFERENCES app.workspace_memberships(workspace_id,user_id) ON DELETE RESTRICT
);

CREATE TABLE app_private.ghq_crm_messages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES app.workspaces(id) ON DELETE CASCADE,
  contact_id uuid NOT NULL,
  contact_point_id uuid NOT NULL,
  sender_id uuid NOT NULL,
  direction text NOT NULL CHECK (direction IN ('outbound','inbound')),
  channel text NOT NULL CHECK (channel IN ('email','sms','whatsapp')),
  subject text CHECK (subject IS NULL OR length(btrim(subject)) BETWEEN 1 AND 300),
  body text NOT NULL CHECK (length(body) BETWEEN 1 AND 10000),
  queued_by_user_id uuid,
  in_reply_to_message_id uuid,
  status text NOT NULL CHECK (status IN ('queued','test_delivered','failed','received')),
  transport_ref text CHECK (transport_ref IS NULL OR length(transport_ref) BETWEEN 1 AND 200),
  error text CHECK (error IS NULL OR length(error) BETWEEN 1 AND 500),
  command_key text CHECK (command_key IS NULL OR command_key ~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$'),
  payload_hash bytea CHECK (payload_hash IS NULL OR octet_length(payload_hash)=32),
  activity_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  settled_at timestamptz,
  UNIQUE (workspace_id, id),
  UNIQUE (workspace_id, command_key),
  FOREIGN KEY (workspace_id, contact_point_id, contact_id) REFERENCES app.contact_points(workspace_id,id,contact_id) ON DELETE RESTRICT,
  FOREIGN KEY (workspace_id, sender_id) REFERENCES app_private.ghq_crm_senders(workspace_id,id) ON DELETE RESTRICT,
  FOREIGN KEY (workspace_id, queued_by_user_id) REFERENCES app.workspace_memberships(workspace_id,user_id) ON DELETE RESTRICT,
  FOREIGN KEY (workspace_id, in_reply_to_message_id) REFERENCES app_private.ghq_crm_messages(workspace_id,id) ON DELETE RESTRICT,
  FOREIGN KEY (workspace_id, activity_id) REFERENCES app.activities(workspace_id,id) ON DELETE RESTRICT,
  CHECK ((direction='outbound') = (queued_by_user_id IS NOT NULL)),
  CHECK ((direction='outbound') = (command_key IS NOT NULL AND payload_hash IS NOT NULL)),
  CHECK ((direction='inbound') = (status='received')),
  CHECK (in_reply_to_message_id IS NULL OR direction='outbound'),
  CHECK ((status IN ('test_delivered','failed','received')) = (settled_at IS NOT NULL))
);
CREATE INDEX ghq_crm_messages_contact ON app_private.ghq_crm_messages(workspace_id, contact_id, created_at DESC, id);
CREATE INDEX ghq_crm_messages_queued_by ON app_private.ghq_crm_messages(workspace_id, queued_by_user_id, created_at DESC)
  WHERE queued_by_user_id IS NOT NULL;

ALTER TABLE app_private.ghq_crm_senders ENABLE ROW LEVEL SECURITY;
ALTER TABLE app_private.ghq_crm_senders FORCE ROW LEVEL SECURITY;
ALTER TABLE app_private.ghq_crm_messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE app_private.ghq_crm_messages FORCE ROW LEVEL SECURITY;
REVOKE ALL ON app_private.ghq_crm_senders, app_private.ghq_crm_messages FROM PUBLIC;
CREATE POLICY ghq_crm_senders_definer ON app_private.ghq_crm_senders TO r72_ghq_staff_definer USING (true) WITH CHECK (true);
CREATE POLICY ghq_crm_messages_definer ON app_private.ghq_crm_messages TO r72_ghq_staff_definer USING (true) WITH CHECK (true);
CREATE POLICY ghq_crm_senders_owner_all ON app_private.ghq_crm_senders FOR ALL TO r72_owner USING (true) WITH CHECK (true);
CREATE POLICY ghq_crm_messages_owner_all ON app_private.ghq_crm_messages FOR ALL TO r72_owner USING (true) WITH CHECK (true);
GRANT SELECT, INSERT, UPDATE (label, status, updated_by_user_id, updated_at) ON app_private.ghq_crm_senders TO r72_ghq_staff_definer;
GRANT SELECT, INSERT, UPDATE (status, transport_ref, error, settled_at) ON app_private.ghq_crm_messages TO r72_ghq_staff_definer;

-- Exactly what the functions below read or write in the shared tables, and nothing else.
CREATE POLICY ghq_staff_users ON app.users FOR SELECT TO r72_ghq_staff_definer USING (true);
-- No password column is granted, so a user made here can never sign in to the portal.
CREATE POLICY ghq_staff_users_insert ON app.users FOR INSERT TO r72_ghq_staff_definer WITH CHECK (status='active');
CREATE POLICY ghq_staff_users_name ON app.users FOR UPDATE TO r72_ghq_staff_definer USING (true) WITH CHECK (true);
CREATE POLICY ghq_staff_workspaces ON app.workspaces FOR SELECT TO r72_ghq_staff_definer USING (true);
CREATE POLICY ghq_staff_memberships ON app.workspace_memberships FOR SELECT TO r72_ghq_staff_definer USING (true);
CREATE POLICY ghq_staff_memberships_insert ON app.workspace_memberships FOR INSERT TO r72_ghq_staff_definer
  WITH CHECK (role='sales' AND status='active' AND workspace_id=app_private.current_workspace_id());
CREATE POLICY ghq_staff_memberships_update ON app.workspace_memberships FOR UPDATE TO r72_ghq_staff_definer
  USING (role='sales' AND workspace_id=app_private.current_workspace_id())
  WITH CHECK (role='sales' AND workspace_id=app_private.current_workspace_id());
CREATE POLICY ghq_staff_contacts ON app.contacts FOR SELECT TO r72_ghq_staff_definer
  USING (workspace_id=app_private.current_workspace_id());
CREATE POLICY ghq_staff_points ON app.contact_points FOR SELECT TO r72_ghq_staff_definer
  USING (workspace_id=app_private.current_workspace_id());
CREATE POLICY ghq_staff_suppressions ON app.communication_suppression_events FOR SELECT TO r72_ghq_staff_definer
  USING (workspace_id=app_private.current_workspace_id());
CREATE POLICY ghq_staff_consents ON app.communication_consent_events FOR SELECT TO r72_ghq_staff_definer
  USING (workspace_id=app_private.current_workspace_id());
CREATE POLICY ghq_staff_activities_insert ON app.activities FOR INSERT TO r72_ghq_staff_definer
  WITH CHECK (workspace_id=app_private.current_workspace_id()
    AND ((actor_kind='user' AND actor_user_id=app_private.current_user_id()) OR (actor_kind='webhook' AND actor_user_id IS NULL)));
GRANT SELECT (id, email, display_name, status, row_version) ON app.users TO r72_ghq_staff_definer;
GRANT INSERT (id, email, display_name, status) ON app.users TO r72_ghq_staff_definer;
GRANT UPDATE (display_name, row_version, updated_at) ON app.users TO r72_ghq_staff_definer;
GRANT SELECT (id, organization_id, status) ON app.workspaces TO r72_ghq_staff_definer;
GRANT SELECT ON app.workspace_memberships TO r72_ghq_staff_definer;
GRANT INSERT (workspace_id, organization_id, user_id, role, status, granted_by_user_id) ON app.workspace_memberships TO r72_ghq_staff_definer;
GRANT UPDATE (status, revoked_at, granted_by_user_id, granted_at, updated_at) ON app.workspace_memberships TO r72_ghq_staff_definer;
GRANT SELECT (id, workspace_id, lifecycle_status, deleted_at) ON app.contacts TO r72_ghq_staff_definer;
GRANT SELECT (id, workspace_id, contact_id, kind, value, consent_status, deleted_at) ON app.contact_points TO r72_ghq_staff_definer;
GRANT SELECT ON app.communication_suppression_events, app.communication_consent_events TO r72_ghq_staff_definer;
GRANT INSERT ON app.activities TO r72_ghq_staff_definer;
GRANT CREATE ON SCHEMA app_private TO r72_ghq_staff_definer;
RESET ROLE;

SET LOCAL ROLE r72_ghq_staff_definer;

CREATE FUNCTION app_private.ghq_staff_actor(p_email text, p_workspace_id uuid)
RETURNS TABLE (user_id uuid, display_name text, role text, can_write boolean, can_manage boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $f$
  SELECT u.id, coalesce(u.display_name, split_part(u.email::text,'@',1)), m.role,
    app_private.can_write_workspace(u.id, m.workspace_id), app_private.can_manage_workspace(u.id, m.workspace_id)
  FROM app.users u JOIN app.workspace_memberships m ON m.user_id=u.id AND m.workspace_id=p_workspace_id
  WHERE lower(u.email::text)=lower(btrim(p_email)) AND u.status='active' AND m.status='active'
    AND app_private.can_write_workspace(u.id, m.workspace_id)
$f$;

CREATE FUNCTION app_private.ghq_staff_members()
RETURNS TABLE (user_id uuid, display_name text, email text, role text, status text, revoked_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $f$
  SELECT u.id, coalesce(u.display_name, split_part(u.email::text,'@',1)),
    CASE WHEN app_private.can_manage_workspace(app_private.current_user_id(), app_private.current_workspace_id())
      THEN u.email::text END,
    m.role, CASE WHEN m.status='active' AND u.status<>'active' THEN 'suspended' ELSE m.status END, m.revoked_at
  FROM app.workspace_memberships m JOIN app.users u ON u.id=m.user_id
  WHERE m.workspace_id=app_private.current_workspace_id()
    AND app_private.has_active_workspace_membership(app_private.current_user_id(), app_private.current_workspace_id())
  ORDER BY (m.status='active') DESC, 2, 1
$f$;

CREATE FUNCTION app_private.ghq_staff_set_access(p_email text, p_display_name text, p_active boolean)
RETURNS TABLE (user_id uuid, status text, changed boolean)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $f$
DECLARE
  v_ws uuid := app_private.current_workspace_id();
  v_caller uuid := app_private.current_user_id();
  v_email text := lower(btrim(p_email));
  v_name text := nullif(btrim(coalesce(p_display_name,'')),'');
  v_org uuid; v_user uuid; v_user_status text; v_m app.workspace_memberships%ROWTYPE;
BEGIN
  IF v_ws IS NULL OR v_caller IS NULL OR NOT app_private.can_manage_workspace(v_caller, v_ws) THEN
    RAISE EXCEPTION 'ghq:forbidden' USING ERRCODE='42501';
  END IF;
  IF v_email IS NULL OR length(v_email) NOT BETWEEN 3 AND 320 OR v_email !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$'
     OR (v_name IS NOT NULL AND length(v_name)>200) OR p_active IS NULL THEN
    RAISE EXCEPTION 'ghq:invalid_request' USING ERRCODE='22023';
  END IF;
  SELECT w.organization_id INTO v_org FROM app.workspaces w WHERE w.id=v_ws AND w.status='active';
  IF v_org IS NULL THEN RAISE EXCEPTION 'ghq:forbidden' USING ERRCODE='42501'; END IF;
  SELECT u.id, u.status INTO v_user, v_user_status FROM app.users u WHERE lower(u.email::text)=v_email FOR UPDATE;
  IF v_user = v_caller THEN RAISE EXCEPTION 'ghq:own_access' USING ERRCODE='22023'; END IF;
  IF v_user IS NOT NULL THEN
    -- Owner, admin and marketer memberships are never changed here (read first: the lock below sees 'sales' rows only).
    IF EXISTS (SELECT 1 FROM app.workspace_memberships m WHERE m.workspace_id=v_ws AND m.user_id=v_user AND m.role<>'sales') THEN
      RAISE EXCEPTION 'ghq:not_staff_membership' USING ERRCODE='22023';
    END IF;
    SELECT * INTO v_m FROM app.workspace_memberships m WHERE m.workspace_id=v_ws AND m.user_id=v_user FOR UPDATE;
  END IF;
  IF NOT p_active THEN
    IF v_user IS NULL OR v_m.user_id IS NULL THEN RAISE EXCEPTION 'ghq:not_found' USING ERRCODE='P0002'; END IF;
    IF v_m.status='revoked' THEN RETURN QUERY SELECT v_user, 'revoked'::text, false; RETURN; END IF;
    UPDATE app.workspace_memberships m SET status='revoked', revoked_at=clock_timestamp(), updated_at=clock_timestamp()
      WHERE m.workspace_id=v_ws AND m.user_id=v_user;
    RETURN QUERY SELECT v_user, 'revoked'::text, true; RETURN;
  END IF;
  IF v_user IS NULL THEN
    v_user := gen_random_uuid();
    INSERT INTO app.users(id,email,display_name,status) VALUES (v_user, v_email, v_name, 'active');
  ELSIF v_user_status<>'active' THEN
    RAISE EXCEPTION 'ghq:user_not_active' USING ERRCODE='22023';
  ELSIF v_name IS NOT NULL THEN
    UPDATE app.users u SET display_name=v_name, row_version=u.row_version+1, updated_at=clock_timestamp()
      WHERE u.id=v_user AND u.display_name IS DISTINCT FROM v_name;
  END IF;
  IF v_m.user_id IS NULL THEN
    INSERT INTO app.workspace_memberships(workspace_id,organization_id,user_id,role,status,granted_by_user_id)
      VALUES (v_ws, v_org, v_user, 'sales', 'active', v_caller);
    RETURN QUERY SELECT v_user, 'active'::text, true; RETURN;
  END IF;
  IF v_m.status='active' THEN RETURN QUERY SELECT v_user, 'active'::text, false; RETURN; END IF;
  UPDATE app.workspace_memberships m SET status='active', revoked_at=NULL, granted_by_user_id=v_caller,
    granted_at=clock_timestamp(), updated_at=clock_timestamp() WHERE m.workspace_id=v_ws AND m.user_id=v_user;
  RETURN QUERY SELECT v_user, 'active'::text, true;
END
$f$;

CREATE FUNCTION app_private.ghq_sender_save(p_channel text, p_label text, p_address text)
RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $f$
DECLARE v_ws uuid := app_private.current_workspace_id(); v_caller uuid := app_private.current_user_id(); v_id uuid;
BEGIN
  IF v_ws IS NULL OR v_caller IS NULL OR NOT app_private.can_manage_workspace(v_caller, v_ws) THEN
    RAISE EXCEPTION 'ghq:forbidden' USING ERRCODE='42501';
  END IF;
  IF p_channel NOT IN ('email','sms','whatsapp') OR length(btrim(coalesce(p_label,''))) NOT BETWEEN 1 AND 120
     OR length(btrim(coalesce(p_address,''))) NOT BETWEEN 3 AND 320
     OR (p_channel='email' AND btrim(p_address) !~ '^[^[:space:]@<>]+@[^[:space:]@<>]+\.[^[:space:]@<>]+$')
     OR (p_channel<>'email' AND btrim(p_address) !~ '^\+[1-9][0-9]{6,14}$') THEN
    RAISE EXCEPTION 'ghq:invalid_sender' USING ERRCODE='22023';
  END IF;
  INSERT INTO app_private.ghq_crm_senders(workspace_id,channel,label,address,created_by_user_id,updated_by_user_id)
    VALUES (v_ws, p_channel, btrim(p_label), CASE WHEN p_channel='email' THEN lower(btrim(p_address)) ELSE btrim(p_address) END, v_caller, v_caller)
  ON CONFLICT (workspace_id, channel, address) DO UPDATE SET label=excluded.label, status='active',
    updated_by_user_id=v_caller, updated_at=statement_timestamp()
  RETURNING id INTO v_id;
  RETURN v_id;
END
$f$;

CREATE FUNCTION app_private.ghq_sender_set_status(p_sender_id uuid, p_status text)
RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $f$
DECLARE v_ws uuid := app_private.current_workspace_id(); v_caller uuid := app_private.current_user_id();
BEGIN
  IF v_ws IS NULL OR v_caller IS NULL OR NOT app_private.can_manage_workspace(v_caller, v_ws) THEN
    RAISE EXCEPTION 'ghq:forbidden' USING ERRCODE='42501';
  END IF;
  IF p_status NOT IN ('active','disabled') THEN RAISE EXCEPTION 'ghq:invalid_request' USING ERRCODE='22023'; END IF;
  UPDATE app_private.ghq_crm_senders s SET status=p_status, updated_by_user_id=v_caller, updated_at=statement_timestamp()
    WHERE s.workspace_id=v_ws AND s.id=p_sender_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'ghq:not_found' USING ERRCODE='P0002'; END IF;
  RETURN true;
END
$f$;

CREATE FUNCTION app_private.ghq_senders()
RETURNS TABLE (id uuid, channel text, label text, address text, transport text, status text, updated_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $f$
  SELECT s.id, s.channel, s.label, s.address, s.transport, s.status, s.updated_at FROM app_private.ghq_crm_senders s
  WHERE s.workspace_id=app_private.current_workspace_id()
    AND app_private.has_active_workspace_membership(app_private.current_user_id(), app_private.current_workspace_id())
  ORDER BY s.status, s.channel, s.label, s.id
$f$;

-- Why a send to this point on this channel is refused, or NULL when the existing permissions allow it.
CREATE FUNCTION app_private.ghq_point_blocked(p_point_id uuid, p_channel text)
RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $f$
  SELECT CASE
    WHEN p.id IS NULL OR p.deleted_at IS NOT NULL THEN 'point_removed'
    WHEN c.id IS NULL OR c.deleted_at IS NOT NULL OR c.lifecycle_status='archived' THEN 'contact_archived'
    WHEN NOT ((p_channel='email' AND p.kind='email') OR (p_channel='sms' AND p.kind='phone')
              OR (p_channel='whatsapp' AND p.kind IN ('whatsapp','phone'))) THEN 'channel_mismatch'
    WHEN p.consent_status='opted_out' THEN 'opted_out'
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

CREATE FUNCTION app_private.ghq_message_queue(p_command_key text, p_payload_hash bytea, p_contact_id uuid, p_point_id uuid,
  p_sender_id uuid, p_subject text, p_body text, p_in_reply_to uuid, p_actor_name text, p_request_id text)
RETURNS TABLE (message_id uuid, activity_id uuid, sender_id uuid, replayed boolean)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $f$
DECLARE
  v_ws uuid := app_private.current_workspace_id(); v_caller uuid := app_private.current_user_id();
  v_existing app_private.ghq_crm_messages%ROWTYPE; v_sender app_private.ghq_crm_senders%ROWTYPE;
  v_reply app_private.ghq_crm_messages%ROWTYPE; v_point_contact uuid; v_blocked text;
  v_message uuid := gen_random_uuid(); v_activity uuid := gen_random_uuid(); v_at timestamptz := clock_timestamp();
BEGIN
  IF v_ws IS NULL OR v_caller IS NULL OR NOT app_private.can_write_workspace(v_caller, v_ws) THEN
    RAISE EXCEPTION 'ghq:forbidden' USING ERRCODE='42501';
  END IF;
  IF p_command_key IS NULL OR p_command_key !~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$' OR octet_length(p_payload_hash)<>32
     OR length(coalesce(p_body,'')) NOT BETWEEN 1 AND 10000 OR (p_subject IS NOT NULL AND length(btrim(p_subject)) NOT BETWEEN 1 AND 300)
     OR length(btrim(coalesce(p_actor_name,''))) NOT BETWEEN 1 AND 200 THEN
    RAISE EXCEPTION 'ghq:invalid_request' USING ERRCODE='22023';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(v_ws::text||':ghq-message:'||p_command_key, 0));
  SELECT * INTO v_existing FROM app_private.ghq_crm_messages m WHERE m.workspace_id=v_ws AND m.command_key=p_command_key;
  IF FOUND THEN
    IF v_existing.payload_hash<>p_payload_hash OR v_existing.queued_by_user_id<>v_caller THEN
      RAISE EXCEPTION 'ghq:request_conflict' USING ERRCODE='23505';
    END IF;
    RETURN QUERY SELECT v_existing.id, v_existing.activity_id, v_existing.sender_id, true; RETURN;
  END IF;
  IF p_in_reply_to IS NOT NULL THEN
    SELECT * INTO v_reply FROM app_private.ghq_crm_messages m WHERE m.workspace_id=v_ws AND m.id=p_in_reply_to;
    IF NOT FOUND OR v_reply.direction<>'inbound' OR v_reply.contact_id<>p_contact_id THEN
      RAISE EXCEPTION 'ghq:reply_unavailable' USING ERRCODE='22023';
    END IF;
    -- A reply goes out from the business address the customer wrote to, and to the point they wrote from.
    IF p_sender_id IS NOT NULL AND p_sender_id<>v_reply.sender_id THEN RAISE EXCEPTION 'ghq:sender_mismatch' USING ERRCODE='22023'; END IF;
    IF p_point_id IS NOT NULL AND p_point_id<>v_reply.contact_point_id THEN RAISE EXCEPTION 'ghq:point_mismatch' USING ERRCODE='22023'; END IF;
    p_sender_id := v_reply.sender_id; p_point_id := v_reply.contact_point_id;
  END IF;
  SELECT * INTO v_sender FROM app_private.ghq_crm_senders s WHERE s.workspace_id=v_ws AND s.id=p_sender_id;
  IF NOT FOUND OR v_sender.status<>'active' THEN RAISE EXCEPTION 'ghq:sender_unavailable' USING ERRCODE='22023'; END IF;
  SELECT p.contact_id INTO v_point_contact FROM app.contact_points p WHERE p.workspace_id=v_ws AND p.id=p_point_id;
  IF v_point_contact IS NULL OR v_point_contact<>p_contact_id THEN RAISE EXCEPTION 'ghq:point_mismatch' USING ERRCODE='22023'; END IF;
  v_blocked := app_private.ghq_point_blocked(p_point_id, v_sender.channel);
  IF v_blocked IS NOT NULL THEN RAISE EXCEPTION 'ghq:%', v_blocked USING ERRCODE='22023'; END IF;
  INSERT INTO app.activities(id,workspace_id,contact_id,activity_type,channel,actor_kind,actor_user_id,subject,body,metadata,
      request_id,correlation_id,occurred_at,created_at)
    VALUES (v_activity, v_ws, p_contact_id, 'crm.message.queued', v_sender.channel, 'user', v_caller,
      left((CASE WHEN p_in_reply_to IS NULL THEN 'Message' ELSE 'Reply' END)||' queued from '||v_sender.label, 500), p_body,
      jsonb_build_object('source','growth_hq_staff','messageId',v_message,'senderId',v_sender.id,'senderLabel',v_sender.label,
        'senderAddress',v_sender.address,'senderTransport',v_sender.transport,'contactPointId',p_point_id,
        'inReplyToMessageId',p_in_reply_to,'subject',p_subject,'actorName',btrim(p_actor_name)),
      left(p_request_id,128), v_message::text, v_at, v_at);
  INSERT INTO app_private.ghq_crm_messages(id,workspace_id,contact_id,contact_point_id,sender_id,direction,channel,subject,body,
      queued_by_user_id,in_reply_to_message_id,status,command_key,payload_hash,activity_id,created_at)
    VALUES (v_message, v_ws, p_contact_id, p_point_id, v_sender.id, 'outbound', v_sender.channel, nullif(btrim(p_subject),''),
      p_body, v_caller, p_in_reply_to, 'queued', p_command_key, p_payload_hash, v_activity, v_at);
  RETURN QUERY SELECT v_message, v_activity, v_sender.id, false;
END
$f$;

-- The test transport settles what it accepted. Only a message queued through a test sender can be settled here.
CREATE FUNCTION app_private.ghq_message_settle_test(p_message_id uuid, p_status text, p_transport_ref text, p_error text)
RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $f$
DECLARE v_ws uuid := app_private.current_workspace_id(); v_caller uuid := app_private.current_user_id();
BEGIN
  IF v_ws IS NULL OR v_caller IS NULL OR NOT app_private.can_write_workspace(v_caller, v_ws) THEN
    RAISE EXCEPTION 'ghq:forbidden' USING ERRCODE='42501';
  END IF;
  IF p_status NOT IN ('test_delivered','failed') THEN RAISE EXCEPTION 'ghq:invalid_request' USING ERRCODE='22023'; END IF;
  UPDATE app_private.ghq_crm_messages m SET status=p_status, transport_ref=left(p_transport_ref,200), error=left(p_error,500),
    settled_at=clock_timestamp()
  WHERE m.workspace_id=v_ws AND m.id=p_message_id AND m.direction='outbound' AND m.status='queued'
    AND EXISTS (SELECT 1 FROM app_private.ghq_crm_senders s WHERE s.workspace_id=m.workspace_id AND s.id=m.sender_id AND s.transport='test');
  RETURN FOUND;
END
$f$;

-- What a test inbound rail hands over: a customer writing to one of the brand's test senders. Never a live provider.
CREATE FUNCTION app_private.ghq_message_test_inbound(p_sender_id uuid, p_point_id uuid, p_body text, p_transport_ref text)
RETURNS TABLE (message_id uuid, activity_id uuid)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $f$
DECLARE v_ws uuid := app_private.current_workspace_id(); v_caller uuid := app_private.current_user_id();
  v_sender app_private.ghq_crm_senders%ROWTYPE; v_contact uuid;
  v_message uuid := gen_random_uuid(); v_activity uuid := gen_random_uuid(); v_at timestamptz := clock_timestamp();
BEGIN
  IF v_ws IS NULL OR v_caller IS NULL OR NOT app_private.can_write_workspace(v_caller, v_ws) THEN
    RAISE EXCEPTION 'ghq:forbidden' USING ERRCODE='42501';
  END IF;
  SELECT * INTO v_sender FROM app_private.ghq_crm_senders s WHERE s.workspace_id=v_ws AND s.id=p_sender_id AND s.transport='test';
  IF NOT FOUND THEN RAISE EXCEPTION 'ghq:sender_unavailable' USING ERRCODE='22023'; END IF;
  SELECT p.contact_id INTO v_contact FROM app.contact_points p WHERE p.workspace_id=v_ws AND p.id=p_point_id AND p.deleted_at IS NULL;
  IF v_contact IS NULL OR length(coalesce(p_body,'')) NOT BETWEEN 1 AND 10000 THEN RAISE EXCEPTION 'ghq:invalid_request' USING ERRCODE='22023'; END IF;
  -- The test rail acts here; activities.request_id is optional and stays empty.
  INSERT INTO app.activities(id,workspace_id,contact_id,activity_type,channel,actor_kind,actor_user_id,subject,body,metadata,
      correlation_id,occurred_at,created_at)
    VALUES (v_activity, v_ws, v_contact, 'crm.message.received', v_sender.channel, 'webhook', NULL,
      left('Message received at '||v_sender.label, 500), p_body,
      jsonb_build_object('source','growth_hq_test_transport','messageId',v_message,'senderId',v_sender.id,'senderLabel',v_sender.label,
        'senderAddress',v_sender.address,'senderTransport',v_sender.transport,'contactPointId',p_point_id),
      v_message::text, v_at, v_at);
  INSERT INTO app_private.ghq_crm_messages(id,workspace_id,contact_id,contact_point_id,sender_id,direction,channel,body,status,
      transport_ref,activity_id,created_at,settled_at)
    VALUES (v_message, v_ws, v_contact, p_point_id, v_sender.id, 'inbound', v_sender.channel, p_body, 'received',
      left(p_transport_ref,200), v_activity, v_at, v_at);
  RETURN QUERY SELECT v_message, v_activity;
END
$f$;

CREATE FUNCTION app_private.ghq_messages(p_contact_id uuid)
RETURNS TABLE (id uuid, direction text, channel text, subject text, body text, status text, error text, sender_id uuid,
  sender_label text, sender_address text, sender_transport text, contact_point_id uuid, queued_by_user_id uuid,
  in_reply_to_message_id uuid, activity_id uuid, created_at timestamptz, settled_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $f$
  SELECT m.id, m.direction, m.channel, m.subject, m.body, m.status, m.error, s.id, s.label, s.address, s.transport,
    m.contact_point_id, m.queued_by_user_id, m.in_reply_to_message_id, m.activity_id, m.created_at, m.settled_at
  FROM app_private.ghq_crm_messages m JOIN app_private.ghq_crm_senders s ON s.workspace_id=m.workspace_id AND s.id=m.sender_id
  WHERE m.workspace_id=app_private.current_workspace_id() AND m.contact_id=p_contact_id
    AND app_private.has_active_workspace_membership(app_private.current_user_id(), app_private.current_workspace_id())
  ORDER BY m.created_at DESC, m.id DESC LIMIT 100
$f$;

RESET ROLE;
SET LOCAL ROLE r72_owner;
REVOKE CREATE ON SCHEMA app_private FROM r72_ghq_staff_definer;
RESET ROLE;

SET LOCAL ROLE r72_ghq_staff_definer;
REVOKE ALL ON FUNCTION app_private.ghq_staff_actor(text,uuid), app_private.ghq_staff_members(),
  app_private.ghq_staff_set_access(text,text,boolean), app_private.ghq_sender_save(text,text,text),
  app_private.ghq_sender_set_status(uuid,text), app_private.ghq_senders(), app_private.ghq_point_blocked(uuid,text),
  app_private.ghq_message_queue(text,bytea,uuid,uuid,uuid,text,text,uuid,text,text),
  app_private.ghq_message_settle_test(uuid,text,text,text), app_private.ghq_message_test_inbound(uuid,uuid,text,text),
  app_private.ghq_messages(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app_private.ghq_staff_actor(text,uuid), app_private.ghq_staff_members(), app_private.ghq_senders(),
  app_private.ghq_point_blocked(uuid,text), app_private.ghq_messages(uuid) TO r72_web, r72_crm_command;
GRANT EXECUTE ON FUNCTION app_private.ghq_staff_set_access(text,text,boolean), app_private.ghq_sender_save(text,text,text),
  app_private.ghq_sender_set_status(uuid,text), app_private.ghq_message_queue(text,bytea,uuid,uuid,uuid,text,text,uuid,text,text),
  app_private.ghq_message_settle_test(uuid,text,text,text), app_private.ghq_message_test_inbound(uuid,uuid,text,text)
  TO r72_crm_command;
RESET ROLE;
