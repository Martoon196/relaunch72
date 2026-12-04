# Native media private pilot

The pilot lives under Creative Studio at `https://app.relaunch72.com`. It uses the
existing Relaunch72 sign-in, brand workspaces and PostgreSQL database. It
supports an owner's MP4 uploads up to 20 MB, saved clip edits, private FFmpeg
previews and downloads, private review, and deletion. Files are stored in the
existing private PostgreSQL blob store. This pilot leaves large disk uploads,
canonical approval handoff, scheduling, and publication outside the route.

The portal requires an authenticated session whose selected workspace matches
`RL72_MEDIA_PILOT_WORKSPACE_ID`. The private SQL commands recheck owner
membership and the session. Missing configuration keeps the pilot unavailable.
The worker uses the same allowlisted workspace. It requires Linux, FFmpeg,
FFprobe, util-linux prlimit and GNU timeout.

The verified web deployment used `f26145a9e594bfd4cd3509c72f657938fc8c1493`
and bundles `0160_group_hq_staff_crm.sql`. Eight existing Relaunch72 workers and
webhooks were still on `cda1d9dc0001bbc8a806c226fd125ccaa598d141`.
Recheck exact running revisions and the protected ledger immediately before a
production change. The order for a pilot on this baseline is:

1. Land the media repair and pilot code through their Linux and real-role
   PostgreSQL checks with the pilot unset. Use the live web revision as
   integration base. The draft's foundation branch alone would omit live CRM
   changes.
2. Use the pinned private owner manifest in `native-media-pilot-schema.ts` as
   consecutive migrations 0161–0172 after 0160. It excludes the canonical
   handoff, release, JIT, planner and calling trigger drafts. Confirm there is
   no competing migration reservation and recheck exact file checksums.
3. Deploy the corresponding compatibility builds to every affected strict
   schema consumer before applying the numbered batch. Keep a verified
   compatibility build for forward recovery. The 160-based bridge recognises
   only the pinned contiguous private pilot prefix. Startup leaves the pilot
   off unless the complete batch is present. The disposable installer stays
   confined to localhost.
4. Use the tested Linux image `Dockerfile.rl72-native-media-worker` for a short,
   scheduled `pilot-batch`. Use the existing database with the function-only
   worker identity. Set the workspace allowlist plus
   `CREATIVE_MEDIA=enabled`, `RL72_MEDIA_WORKER_ENABLED=true`,
   `RL72_MEDIA_LOCAL_RENDER_ENABLED=true`, `RL72_MEDIA_DISPATCH_ENABLED=true`,
   `RL72_MEDIA_RETENTION_ENABLED=true`. Each batch checks retention and handles at
   most one source inspection or render before exiting.
   Leave the large-file and calendar paths disabled. Verify a synthetic short
   job and the Linux orphan cleanup and memory limits in isolation before
   letting the portal enqueue the first owner job.
5. On the existing web deployment, set only `CREATIVE_MEDIA=enabled`,
   `RL72_MEDIA_LOCAL_RENDER_ENABLED=true`, `RL72_MEDIA_RETENTION_ENABLED=true`
   and the chosen `RL72_MEDIA_PILOT_WORKSPACE_ID` for the private route.
   Verify readiness, the selected owner's upload, edit, render, download and
   deletion flow, and a different workspace's lack of access.

To disable the pilot, remove the web allowlist and stop the offline worker.
Leave the applied schema and existing media intact so an exact
schema-compatible deployment can restore access. Earlier binaries that
reject a newer ledger are unsuitable as rollback targets.
