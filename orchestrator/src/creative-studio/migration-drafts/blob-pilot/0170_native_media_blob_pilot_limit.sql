-- Production pilot accepts only PostgreSQL-backed video blobs up to 20 MB.
SET LOCAL ROLE r72_owner;
ALTER TABLE app.creative_media_source_videos ADD CONSTRAINT creative_media_source_video_blob_pilot
  CHECK (storage_kind = 'pg_blob' AND blob_id IS NOT NULL AND object_key IS NULL AND byte_length <= 20000000);
