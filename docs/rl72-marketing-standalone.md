# RL72 Marketing owner release

The standalone portal serves the private content workspace, creative studio, native video editing and rendering, affiliate previews, and private Boosters and campaign kits. It uses a new PostgreSQL database. A separate Render job checks the media queue every two minutes, processes at most one clip check or export, and exits. Provider-backed generation, publishing, sending, and the Growth HQ lead handoff are outside this release.

Use `render.rl72-marketing.yaml` as the Blueprint path. Review the sync for a new web service, short-running scheduled render job, and a new database. Set `RL72_MARKETING_OWNER_EMAIL` and `RL72_MARKETING_FIRST_PASSWORD` on the web service in Render, then deploy. Use a unique password of at least 12 characters, consistent with the existing portal. The pre-deploy command installs the schema and provisions the first owner. Subsequent installs reuse that owner's account.

After the first deploy, check `/ready`, sign in at `/portal/login`, and open `/portal/seo-blog`. Use a small synthetic clip to verify upload, render, download, and private review. The local release check used an empty PostgreSQL 16 database, the new owner login, and real FFmpeg through a Windows test adapter. The first hosted deploy exercises the Linux Docker image and Render database provisioning.
