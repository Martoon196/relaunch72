-- PRIVATE DRAFT: append-only editable video plans bound to existing private source bytes.
-- All plans remain PRIVATE. NO publishing, cost admission or provider calls.
SET LOCAL lock_timeout='5s';SET LOCAL statement_timeout='60s';
SET LOCAL ROLE r72_owner;
CREATE TABLE app.creative_media_edit_projects(
 workspace_id uuid NOT NULL REFERENCES app.seo_blog_brands(workspace_id),
 id uuid NOT NULL,revision integer NOT NULL CHECK(revision BETWEEN 1 AND 100),
 source_id uuid NOT NULL,source_sha256 text NOT NULL CHECK(source_sha256~'^[a-f0-9]{64}$'),
 plan jsonb NOT NULL CHECK(jsonb_typeof(plan)='object' AND octet_length(plan::text)<=12000),
 plan_sha256 text NOT NULL CHECK(plan_sha256~'^[a-f0-9]{64}$'),
 created_by uuid NOT NULL REFERENCES app.users(id),
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY(workspace_id,id,revision),
 FOREIGN KEY(workspace_id,source_id) REFERENCES app.creative_media_source_videos(workspace_id,id)
);
CREATE TABLE app.creative_media_edit_commands(
 workspace_id uuid NOT NULL REFERENCES app.seo_blog_brands(workspace_id),
 command_id uuid NOT NULL,project_id uuid NOT NULL,revision integer NOT NULL,
 plan_sha256 text NOT NULL CHECK(plan_sha256~'^[a-f0-9]{64}$'),
 actor_user_id uuid NOT NULL REFERENCES app.users(id),
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY(workspace_id,command_id),
 FOREIGN KEY(workspace_id,project_id,revision) REFERENCES app.creative_media_edit_projects(workspace_id,id,revision)
);
DO $tables$
DECLARE t text;
BEGIN
 FOREACH t IN ARRAY ARRAY['creative_media_edit_projects','creative_media_edit_commands'] LOOP
 EXECUTE format('ALTER TABLE app.%I ENABLE ROW LEVEL SECURITY',t);
 EXECUTE format('ALTER TABLE app.%I FORCE ROW LEVEL SECURITY',t);
 EXECUTE format('REVOKE ALL ON app.%I FROM PUBLIC,r72_worker,r72_web,r72_content_command',t);
 EXECUTE format('CREATE POLICY %I ON app.%I FOR ALL TO r72_owner USING(true) WITH CHECK(true)',t||'_owner',t);
 EXECUTE format('CREATE POLICY %I ON app.%I FOR ALL TO r72_creative_studio_definer USING(workspace_id=app_private.current_workspace_id()) WITH CHECK(workspace_id=app_private.current_workspace_id())',t||'_scope',t);
 EXECUTE format('GRANT SELECT,INSERT ON app.%I TO r72_creative_studio_definer',t);
 EXECUTE format('CREATE TRIGGER %I BEFORE UPDATE OR DELETE ON app.%I FOR EACH ROW EXECUTE FUNCTION app_private.seo_blog_append_only()',t||'_immutable',t);
 INSERT INTO app_private.workspace_table_registry(schema_name,table_name,workspace_column)
  VALUES('app',t,'workspace_id');
 END LOOP;
END $tables$;
GRANT SELECT ON app.creative_media_source_videos TO r72_creative_studio_definer;
GRANT CREATE ON SCHEMA app_private TO r72_creative_studio_definer;
SET LOCAL ROLE r72_creative_studio_definer;
CREATE FUNCTION app_private.creative_media_validate_edit(p_plan jsonb,p_source_ms bigint DEFAULT NULL)
RETURNS void LANGUAGE plpgsql IMMUTABLE SET search_path=pg_catalog AS $f$
DECLARE clip jsonb; start_ms bigint; end_ms bigint; clip_ms numeric; total_ms numeric:=0;
BEGIN
 IF jsonb_typeof(p_plan) IS DISTINCT FROM 'object'
  OR coalesce(p_plan->>'canvas','') NOT IN('portrait','square','landscape')
  OR jsonb_typeof(p_plan->'canvas') IS DISTINCT FROM 'string'
  OR jsonb_typeof(p_plan->'clips') IS DISTINCT FROM 'array'
  OR jsonb_typeof(p_plan->'disclosure') IS DISTINCT FROM 'string'
  OR length(p_plan->>'disclosure')>280 OR p_plan->>'disclosure'~'[<>[:cntrl:]]'
  OR p_plan->>'disclosure'!~*'(^|[[:space:]])#ad([[:space:]]|$)' THEN
  RAISE EXCEPTION 'Invalid or incomplete timeline' USING ERRCODE='22023'; END IF;
 IF jsonb_array_length(p_plan->'clips') NOT BETWEEN 1 AND 12 THEN
  RAISE EXCEPTION 'Add one to twelve timeline clips' USING ERRCODE='22023'; END IF;
 FOR clip IN SELECT value FROM jsonb_array_elements(p_plan->'clips') LOOP
  IF jsonb_typeof(clip) IS DISTINCT FROM 'object'
   OR jsonb_typeof(clip->'startMs') IS DISTINCT FROM 'number' OR coalesce(clip->>'startMs','')!~'^[0-9]{1,8}$'
   OR jsonb_typeof(clip->'endMs') IS DISTINCT FROM 'number' OR coalesce(clip->>'endMs','')!~'^[0-9]{1,8}$'
   OR jsonb_typeof(clip->'speed') IS DISTINCT FROM 'number'
   OR jsonb_typeof(clip->'caption') IS DISTINCT FROM 'string'
   OR length(clip->>'caption')>240 OR clip->>'caption'~'[<>[:cntrl:]]'
   OR coalesce(clip->>'transition','') NOT IN('cut','fade')
   OR (clip ? 'volume' AND jsonb_typeof(clip->'volume') IS DISTINCT FROM 'number') THEN
   RAISE EXCEPTION 'Invalid clip fields in timeline' USING ERRCODE='22023'; END IF;
  IF (clip->>'speed')::numeric NOT IN(0.5,1,2)
   OR (clip ? 'volume' AND (clip->>'volume')::numeric NOT IN(0,0.25,0.5,1)) THEN
   RAISE EXCEPTION 'Invalid clip speed or volume' USING ERRCODE='22023'; END IF;
  start_ms:=(clip->>'startMs')::bigint; end_ms:=(clip->>'endMs')::bigint;
  clip_ms:=(end_ms-start_ms)/(clip->>'speed')::numeric;
  IF end_ms>36000000 OR (p_source_ms IS NOT NULL AND end_ms>p_source_ms)
   OR clip_ms NOT BETWEEN 1000 AND 120000 THEN
   RAISE EXCEPTION 'Timeline clips must last 1–120 seconds and stay within the uploaded video.' USING ERRCODE='22023'; END IF;
  total_ms:=total_ms+clip_ms;
 END LOOP;
 IF total_ms>300000 THEN
  RAISE EXCEPTION 'Videos can be up to five minutes long.' USING ERRCODE='22023'; END IF;
END $f$;
REVOKE ALL ON FUNCTION app_private.creative_media_validate_edit(jsonb,bigint) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app_private.creative_media_validate_edit(jsonb,bigint) TO r72_native_video_definer;

CREATE FUNCTION app_private.creative_media_edit_command(
 p_workspace uuid,p_session bytea,p_action text,p_input jsonb
) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $f$
DECLARE actor uuid; project_id uuid;cmd uuid;source_id uuid;source app.creative_media_source_videos;
 old app.creative_media_edit_projects;previous integer;requested integer;replay app.creative_media_edit_commands;
 raw text;plan_data jsonb;sha text;
BEGIN
 IF p_session IS NULL OR app_private.current_actor_kind()<>'user' THEN
  RAISE EXCEPTION 'Owner editor session required' USING ERRCODE='42501'; END IF;
 actor:=app_private.seo_media_owner(p_workspace,p_session);
 IF p_action='list' THEN
  RETURN coalesce((SELECT jsonb_agg(jsonb_build_object('id',p.id,'revision',p.revision,
   'sourceId',p.source_id,'sourceSha256',p.source_sha256,'plan',p.plan,
   'planSha256',p.plan_sha256,'createdAt',p.created_at) ORDER BY p.created_at DESC)
   FROM (SELECT DISTINCT ON (id) * FROM app.creative_media_edit_projects
    WHERE workspace_id=p_workspace AND NOT EXISTS(SELECT 1 FROM app.creative_media_erasures e WHERE e.workspace_id=p_workspace AND e.kind='source' AND e.id=creative_media_edit_projects.source_id) ORDER BY id,revision DESC) p),'[]'::jsonb);
 END IF;
 IF p_action NOT IN('get','save') OR p_input IS NULL OR jsonb_typeof(p_input)<>'object'
   OR octet_length(p_input::text)>16000 THEN
  RAISE EXCEPTION 'Unsupported timeline action' USING ERRCODE='22023'; END IF;
 IF coalesce(p_input->>'projectId','')!~'^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
 THEN RAISE EXCEPTION 'Invalid timeline project id' USING ERRCODE='22023'; END IF;
 project_id:=(p_input->>'projectId')::uuid;
 IF p_action='get' THEN
  SELECT * INTO old FROM app.creative_media_edit_projects
   WHERE workspace_id=p_workspace AND id=project_id ORDER BY revision DESC LIMIT 1;
  IF old.id IS NULL OR EXISTS(SELECT 1 FROM app.creative_media_erasures e WHERE e.workspace_id=p_workspace AND e.kind='source' AND e.id=old.source_id) THEN RETURN 'null'::jsonb; END IF;
  RETURN jsonb_build_object('id',old.id,'revision',old.revision,
   'sourceId',old.source_id,'sourceSha256',old.source_sha256,
   'plan',old.plan,'planSha256',old.plan_sha256,'createdAt',old.created_at);
 END IF;
 IF coalesce(p_input->>'commandId','')!~'^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
 OR coalesce(p_input->>'sourceId','')!~'^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
 OR coalesce(p_input->>'sourceSha256','')!~'^[a-f0-9]{64}$'
 OR coalesce(p_input->>'planSha256','')!~'^[a-f0-9]{64}$'
 OR coalesce(p_input->>'expectedRevision','')!~'^(0|[1-9][0-9]{0,2})$' THEN
  RAISE EXCEPTION 'Invalid edit submission' USING ERRCODE='22023'; END IF;
 cmd:=(p_input->>'commandId')::uuid; source_id:=(p_input->>'sourceId')::uuid;
 requested:=(p_input->>'expectedRevision')::integer;
 raw:=p_input->>'planRaw';
 IF raw IS NULL OR octet_length(raw) NOT BETWEEN 40 AND 12000
 OR encode(public.digest(raw,'sha256'),'hex') IS DISTINCT FROM p_input->>'planSha256' THEN
  RAISE EXCEPTION 'Reviewed timeline digest mismatch' USING ERRCODE='22023'; END IF;
 plan_data:=raw::jsonb;
 PERFORM app_private.creative_media_validate_edit(plan_data);
 SELECT * INTO source FROM app.creative_media_source_videos
 WHERE workspace_id=p_workspace AND id=source_id;
 IF source.id IS NULL OR source.sha256 IS DISTINCT FROM p_input->>'sourceSha256' THEN
  RAISE EXCEPTION 'Source not in this private workspace or digest changed' USING ERRCODE='42501'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('rl72-media-lifecycle:'||p_workspace::text,0));
 IF EXISTS(SELECT 1 FROM app.creative_media_erasures e WHERE e.workspace_id=p_workspace AND e.kind='source' AND e.id=source.id) THEN
  RAISE EXCEPTION 'This source was deleted. Choose another video.' USING ERRCODE='55000'; END IF;
 PERFORM app_private.creative_media_validate_edit(plan_data,(SELECT probe.duration_ms FROM app.creative_media_video_probes probe
  WHERE probe.workspace_id=p_workspace AND probe.source_id=source.id AND probe.status='verified_technical'));
 PERFORM pg_advisory_xact_lock(hashtextextended('rl72-video-edit:'||p_workspace::text||':'||project_id::text,0));
 SELECT * INTO replay FROM app.creative_media_edit_commands
  WHERE workspace_id=p_workspace AND command_id=cmd;
 IF replay.command_id IS NOT NULL THEN
  IF replay.project_id IS DISTINCT FROM project_id OR replay.plan_sha256 IS DISTINCT FROM p_input->>'planSha256'
  THEN RAISE EXCEPTION 'Timeline command replay changed content' USING ERRCODE='40001'; END IF;
  RETURN jsonb_build_object('id',project_id,'revision',replay.revision,'replayed',true);
 END IF;
 SELECT coalesce(max(revision),0) INTO previous FROM app.creative_media_edit_projects
 WHERE workspace_id=p_workspace AND id=project_id;
 IF previous<>requested OR previous>=100 THEN
  RAISE EXCEPTION 'Timeline changed; refresh version' USING ERRCODE='40001'; END IF;
 INSERT INTO app.creative_media_edit_projects(workspace_id,id,revision,source_id,source_sha256,
  plan,plan_sha256,created_by)
 VALUES(p_workspace,project_id,previous+1,source_id,source.sha256,plan_data,
  p_input->>'planSha256',actor);
 INSERT INTO app.creative_media_edit_commands(workspace_id,command_id,project_id,revision,
  plan_sha256,actor_user_id)
 VALUES(p_workspace,cmd,project_id,previous+1,p_input->>'planSha256',actor);
 RETURN jsonb_build_object('id',project_id,'revision',previous+1,'replayed',false);
END $f$;
REVOKE ALL ON FUNCTION app_private.creative_media_edit_command(uuid,bytea,text,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app_private.creative_media_edit_command(uuid,bytea,text,jsonb)
 TO r72_content_command;
RESET ROLE;SET LOCAL ROLE r72_owner;
REVOKE CREATE ON SCHEMA app_private FROM r72_creative_studio_definer;
