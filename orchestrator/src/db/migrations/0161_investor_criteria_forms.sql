-- Share one typed investor profile between a workspace's CRM and its own published form.
SET LOCAL ROLE r72_owner;
ALTER TABLE app.investor_requirements ADD COLUMN criteria jsonb
  CHECK (criteria IS NULL OR (jsonb_typeof(criteria) = 'object' AND length(criteria::text) <= 6000));
GRANT CREATE ON SCHEMA app_private TO r72_investor_programme_definer;
GRANT SELECT, INSERT ON app.investor_requirements, app.opportunities TO r72_investor_programme_definer;
CREATE POLICY investor_fit_requirements_definer ON app.investor_requirements TO r72_investor_programme_definer
  USING (true) WITH CHECK (true);
CREATE POLICY investor_fit_opportunities_definer ON app.opportunities TO r72_investor_programme_definer
  USING (true) WITH CHECK (true);
RESET ROLE;
SET LOCAL ROLE r72_investor_programme_definer;

CREATE FUNCTION app_private.capture_investor_fit(
  p_slug text, p_nonce bytea, p_mhp boolean, p_name text, p_email text, p_offer text,
  p_profile jsonb
) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $f$
DECLARE
  ws uuid;
  cid uuid;
  opt_in_key text;
  is_new boolean;
  first_stage record;
  criteria_applied boolean;
BEGIN
  IF p_nonce IS NULL OR octet_length(p_nonce) <> 32 OR p_mhp IS NULL THEN
    RAISE EXCEPTION 'Invalid signup' USING ERRCODE = '22023';
  END IF;
  SELECT s.workspace_id INTO ws FROM app.investor_sites s
  WHERE s.slug = p_slug AND s.published AND s.privacy_url <> '' FOR UPDATE OF s;
  IF NOT FOUND OR app_private.public_investor_site_scoped(p_slug, p_mhp) IS NULL THEN
    RAISE EXCEPTION 'Site unavailable' USING ERRCODE = '42501';
  END IF;
  opt_in_key := 'investor-site:' || encode(p_nonce, 'hex');
  IF p_profile IS NULL THEN
    SELECT NOT EXISTS(SELECT 1 FROM app_private.investor_site_submissions WHERE workspace_id = ws AND nonce_hash = p_nonce) INTO is_new;
    PERFORM app_private.capture_investor_site_enquiry_scoped(
      p_slug,p_nonce,p_name,p_email,'Requested deal filter: ' || p_offer,p_mhp);
  END IF;
  SELECT a.contact_id INTO cid FROM app.activities a
  JOIN app.contacts c ON c.workspace_id = a.workspace_id AND c.id = a.contact_id
  WHERE a.workspace_id = ws AND a.request_id = opt_in_key AND a.activity_type = 'investor.site.enquiry'
    AND a.body = 'Requested deal filter: ' || p_offer AND c.deleted_at IS NULL AND c.lifecycle_status <> 'archived';
  IF cid IS NULL THEN RAISE EXCEPTION 'Start with the signup' USING ERRCODE = '42501'; END IF;

  IF p_profile IS NULL THEN
    IF is_new AND NOT EXISTS(SELECT 1 FROM app.opportunities WHERE workspace_id = ws AND contact_id = cid AND status = 'open') THEN
      SELECT stage.id AS stage_id, pipe.id AS pipeline_id INTO first_stage
      FROM app.pipelines pipe JOIN app.pipeline_stages stage ON stage.workspace_id = pipe.workspace_id AND stage.pipeline_id = pipe.id
      WHERE pipe.workspace_id = ws AND pipe.is_default AND stage.stage_type = 'open'
      ORDER BY stage.position, stage.id LIMIT 1;
      IF NOT FOUND THEN RAISE EXCEPTION 'Pipeline unavailable' USING ERRCODE = '42501'; END IF;
      INSERT INTO app.opportunities(workspace_id,contact_id,pipeline_id,stage_id,name)
      VALUES(ws,cid,first_stage.pipeline_id,first_stage.stage_id,'Investor guide signup');
    END IF;
    RETURN true;
  END IF;

  IF jsonb_typeof(p_profile) <> 'object' OR length(p_profile::text) > 8000
    OR jsonb_typeof(p_profile->'criteria') IS DISTINCT FROM 'object'
    OR coalesce(length(p_profile->>'capital'), 0) NOT BETWEEN 1 AND 500
    OR coalesce(length(p_profile->>'locations'), 0) NOT BETWEEN 1 AND 1000
    OR coalesce(length(p_profile->>'interests'), 0) NOT BETWEEN 1 AND 1000
    OR coalesce(length(p_profile->>'timeframe'), 0) NOT BETWEEN 1 AND 500
    OR coalesce(length(p_profile->>'notes'), 0) > 1200 THEN
    RAISE EXCEPTION 'Invalid criteria' USING ERRCODE = '22023';
  END IF;
  opt_in_key := 'investor-fit:' || encode(p_nonce, 'hex');
  SELECT (metadata->>'applied')::boolean INTO criteria_applied FROM app.activities
  WHERE workspace_id = ws AND request_id = opt_in_key AND activity_type = 'investor.criteria.submitted';
  IF FOUND THEN RETURN criteria_applied; END IF;

  -- A new signup does not prove mailbox ownership. Preserve anything already on the CRM record.
  INSERT INTO app.investor_requirements(workspace_id,contact_id,capital_notes,locations,interests,timeframe,notes,criteria)
  VALUES(ws,cid,p_profile->>'capital',p_profile->>'locations',p_profile->>'interests',p_profile->>'timeframe',p_profile->>'notes',p_profile->'criteria')
  ON CONFLICT(workspace_id,contact_id) DO NOTHING;
  criteria_applied := FOUND;
  INSERT INTO app.activities(workspace_id,contact_id,activity_type,channel,actor_kind,subject,body,metadata,request_id)
  VALUES(ws,cid,'investor.criteria.submitted','crm','system',
    CASE WHEN criteria_applied THEN 'Investor criteria submitted' ELSE 'Investor criteria update to review' END,
    concat_ws(E'\n', p_profile->>'interests', p_profile->>'locations', p_profile->>'capital', p_profile->>'funding', p_profile->>'timeframe', nullif(p_profile->>'notes','')),
    jsonb_build_object('criteria',p_profile->'criteria','applied',criteria_applied,'requestedDealUpdates',true,'site',p_slug),opt_in_key);
  RETURN criteria_applied;
END $f$;

REVOKE ALL ON FUNCTION app_private.capture_investor_fit(text,bytea,boolean,text,text,text,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app_private.capture_investor_fit(text,bytea,boolean,text,text,text,jsonb) TO r72_identity_command;
RESET ROLE;
SET LOCAL ROLE r72_owner;
REVOKE CREATE ON SCHEMA app_private FROM r72_investor_programme_definer;
RESET ROLE;
