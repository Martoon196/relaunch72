# Native video integration handoff

All capabilities are dark. PR #108 stays draft. Claude owns route/server wiring, production migration names/numbers, service mount and live verification. Do not run the disposable bootstrap on production.

Production's affiliate layer is authoritative. Duplicate creative-media product/report/link-evidence stores and drafts, the shared Creative Studio service hook, and paid-provider modules/views are removed. No shared application source or package manifest differs from the merged foundation; `.env.example` only documents dark native gates.

## Active drafts, exact application order

1. `native-video-role.sql`
2. `media-erasure-table.sql`
3. `source-videos.sql`
4. `source-private-preview.sql`
5. `source-video-probe.sql`
6. `edit-projects.sql`
7. `local-render-jobs.sql`
8. `local-output-private-review.sql`
9. `media-worker-dispatch.sql`
10. `local-video-canonical-handoff.sql`
11. `private-object-sources.sql`
12. `native-video-release.sql`
13. `media-retention.sql`
14. `native-video-jit.sql`
15. `native-video-planner.sql`
16. `native-video-call-trigger.sql`
17. `media-metadata-erasure.sql`

`migration-drafts/apply-to-disposable.mjs` is authoritative for this native-only list. All draft filenames are descriptive, without production-style numbers. `affiliate-link-distribution.sql` remains parked and unchanged, outside this manifest, for the later affiliate-article rework. It cannot apply without its retired affiliate schema and must not be included in production's native migration batch.

## Required integration hooks

- Source owner upload/private streaming: `media-video-source-pg-store.ts`, `media-object-sources.ts`, `PrivateMediaFiles`, source/large-upload views. H.264 up to 1080p; durable private disk shared between upload and worker. Root is configured using `RL72_MEDIA_PRIVATE_FILES_ROOT`.
- Saved timeline/editor: `media-edit-pg-store.ts`, editor view and cut-editor script. Plan JSON is hidden transport, never an owner-facing fallback. Always-visible `#ad` is a fixed renderer overlay; captions wrap and shorten to six lines.
- Queue/render/status/preview: `media-local-render-pg-store.ts`, local render view and byte-range helper. Exports must be below 20,000,000 bytes. The renderer adjusts bitrate and independently measures the finished export. Keep immutable exact-source/edit checks.
- Private review: `media-local-output-review.ts`, `media-private-review.ts`, local output review view. Canonical approval remains the publication approval; no second media authorization.
- Erasure and retention: `PgMediaErasureOwner.erase` and `.setRetention`, erasure/retention forms. Owner session, CSRF and explicit consent required. NULL retention means indefinite; never silently opt an existing library into expiry. Missing disk leaves deletion pending. Connect provider takedown and backup policies separately.
- Native calendar: `PgNativeVideoPlanner` and `PgNativeVideoJitWorker`. Use the existing canonical campaign revision, enqueue, scoped revalidation proof, claim and calling transport. Current rails: Instagram/LinkedIn. Original planning attestations may expire while waiting; near-slot JIT proof remains exactly 15 minutes.
- Calling: `native-video-call-trigger.sql` installs a column-only WHEN for entering calling. Classification is inside the definer trigger; posting roles do not need permission on a classifier helper. Wrap the existing media resolver with `createNativeVideoMediaResolver`; preserve canonical emergency/provider-effect gates and settlement.
- Worker: invoke `node --import tsx orchestrator/src/workers/creative-media/cli.ts serve` from repository root. No npm package hook is added. Native commands: serve, tick, probe, render-local, cleanup-objects, attest-native. Paid submit/reconcile/probe-output commands no longer exist. Native service does not call the parked click-retention SQL.

## Dark gates

`CREATIVE_MEDIA=enabled` plus the applicable boolean flags (all false in `.env.example`):

- `RL72_MEDIA_WORKER_ENABLED`
- `RL72_MEDIA_LOCAL_RENDER_ENABLED`
- `RL72_MEDIA_DISPATCH_ENABLED`
- `RL72_MEDIA_SERVICE_ENABLED`
- `RL72_MEDIA_RETENTION_ENABLED`
- `RL72_MEDIA_PRIVATE_FILES_ENABLED`
- `RL72_MEDIA_CANONICAL_HANDOFF_ENABLED`
- `RL72_MEDIA_NATIVE_CALENDAR_ENABLED`
- `RL72_MEDIA_VIDEO_RELEASE_ENABLED`

The parked page gate `RL72_MEDIA_AFFILIATE_PAGES_ENABLED` also stays false. Public pages, beacon signing/verification, and their legacy SQL remain unmounted for a later production affiliate-article adapter. Owner publication fails explicitly until that adapter exists. Do not revive the deleted duplicate stores.

## Verification

`media-visible-disclosure.test.ts` OCRs actual exported frames with a 240-character caption across three canvases. `native-calendar-local-run.mjs` bootstraps a fresh disposable PostgreSQL and the native-only manifest, then runs the native render and three-day clock tests. CI repeats these checks. FFmpeg, FFprobe, DejaVu Sans Mono Bold and Tesseract are required for pixel/OCR tests.

The clock proof uses libfaketime solely in PostgreSQL, not Node, and real canonical planner/claim/calling functions. A separate rolled-back cloned text-job fixture tests trigger isolation with revoked media grants; it is not planner proof. No triggers, foreign keys or replication settings are disabled. Provider inventory/webhooks remain explicit fixtures. Live OAuth, provider publishing and platform previews remain Claude's integration checks.

## Third audit corrections (supersede earlier descriptions)

The calling trigger's WHEN contains column comparisons only. Classification happens inside the canonical-owner definer trigger; a posting role's EXECUTE grant on the former classifier is irrelevant, including for cancel/fail/requeue. Reproduce with `bash orchestrator/test/tools/repro-native-trigger-grant.sh` against the disposable clock harness.

Probe claims are durable in `creative_media_probe_retries` before any decoding. Expired claims can be taken over with a new token, transient receipts back off for one or five minutes, and all starts count toward the same three-attempt cap. The owner library shows exhausted checks and invites a new upload. Reproduce with `bash orchestrator/test/tools/repro-native-probe-starvation.sh` against a bootstrapped disposable database.

The edit limit is five minutes total, 1–120 output seconds per clip. Both save and queue SQL validate timing and required fields. Queueing requires a verified source and checks measured source bounds and erasure. The final encoder reserves a fraction of a second for packet and frame rounding. Failed jobs show a next step and promise a retry only while an attempt remains.

Captions use bundled DejaVu Sans and generated glyph metrics. They wrap at word boundaries into at most six lines; long captions shorten with an ellipsis. Characters are counted as Unicode code points. Supported Latin glyphs/punctuation are checked against the bundled cmap; emoji, Arabic and other unsupported scripts are refused with an explicit message. There is no editable disclosure box: the renderer always draws #ad. Font licence is included under creative-studio/assets/.

Small database uploads are capped at 50 active sources / 200 MB per workspace. Slots free only after payload erasure completes; replays do not consume another slot. Upload screens explicitly require H.264 MP4 up to 1080p and explain that HEVC/iPhone High Efficiency and WebM need conversion first.

The native-only definer is now `r72_native_video_definer`. The old `r72_media_job_definer`, if created by another bootstrap identity, is left untouched rather than adopted or granted by an unauthorised creator. The disposable proof precreates that legacy role under a different creator, applies all native drafts as non-superuser ci_migrator, and runs source/render/retention/discovery operations as r72_worker.

Apply `media-metadata-erasure.sql` as draft 17 before running cleanup. On the first sweep, tombstoned source filenames become “Deleted video” and saved edit plans and upload details are redacted. Cancellation and expired-upload cleanup remove upload details while preserving storage identity for retries. Canonical approval history retains the submitted title and publication caption because attestations and approvals reference their original hashes. The owner sees that scope before deleting. Confirm acceptance of this retention policy before any customer rollout, or implement a canonical deletion cascade as a separate change.

The disposable installer applies the complete manifest in one transaction, records its checksum, and treats a matching rerun as a no-op. It refuses untracked partial installs and checksum changes before applying drafts. Rebuild a partial disposable database from the foundation. If live media data ever exists under a different manifest, design a forward migration from its actual catalog and review data preservation before rollout. For numbered migrations, use a single designated non-superuser bootstrap identity with SET membership in `r72_owner` and authority to create the native definer or arrange its SET grant to `r72_owner` in advance. Keep the 17 drafts in the listed order and allocate free numbers from the integration target's ledger.

The Linux worker uses GNU `timeout` and `prlimit` to bound the encoder even if Node exits abruptly. A startup and periodic sweep removes worker-owned temporary render directories unchanged for ten minutes. A lost render claim aborts its encoder on the next heartbeat. Validate the packaged worker's process limits, SIGKILL/restart cleanup, disk permissions and throughput on Linux before enabling it.

The documented full preparation/render command can peak around **330 MiB**, as Claude independently measured. Earlier ~212 MiB figures measured only a constrained renderer subprocess tree and must not be presented as the whole command. CI now samples the entire download/normalise/bundle/probe/render process tree separately from the inner renderer, under the same 1.5 GiB aggregate RSS watchdog. These are RSS samples, not cgroup measurements.

The full suite is additionally run using `node orchestrator/test/tools/run-without-tesseract.mjs`. That runner constructs a PATH without Tesseract, changes no system binaries, and checks the OCR test skips cleanly. The ordinary OCR run remains enabled where Tesseract is installed.


Measured scope correction: exact-code CI run #255 recorded **484,340 KiB (~473 MiB)** for the whole preparation/render command (307.68 seconds), and **215,076 KiB (~210 MiB)** for the nested renderer tree (74.14 seconds). Both stayed under the 1.5 GiB aggregate RSS watchdog. Claude’s earlier ~330 MiB whole-command measurement was on a different environment/revision. Neither the ~212 MiB historical figure nor the ~210 MiB nested figure describes the whole documented command. Missing bundled font assets now fail explicitly rather than allowing machine font fallback.
