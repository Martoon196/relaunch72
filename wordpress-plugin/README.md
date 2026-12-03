# Relaunch72 Publisher & SEO (WordPress plugin)

- Source: `relaunch72-publisher/` (PHP 7.4+, WordPress 6.4+). A site-configurable SEO plugin (per-post SEO box; site-wide templates, robots, social, schema and sitemap controls) that works alone or defers to Yoast SEO / Rank Math, plus the signed Relaunch72 publishing connection. Protocol, supported configurations, security, installation and rollback: [docs/seo-blog-wordpress.md](../docs/seo-blog-wordpress.md).
- Installable ZIP: `dist/relaunch72-publisher-<version>.zip` plus `.sha256`. Rebuild deterministically with `node wordpress-plugin/build-zip.mjs` (sorted entries, fixed timestamps: the same source gives the same digest).

## Thrive Lead Capture

Lead Capture starts disabled. In Relaunch72 → Lead Capture, use the site ID shown on the page and configure the primary Thrive form by its exact identifier. The form identifier and field paths refer to the payload passed to Thrive's `tcb_api_form_submit` action. Dots select nested fields. Inspect the installed Thrive form before filling in the mapping. Field names in the disposable harness are examples.

To send directly to Relaunch72, select **First-party Thrive webhook** in Lead Capture and save the exact form identifier. The admin panel shows the webhook URL and a button to reveal its form-specific key. In Thrive Architect 11.4 or later, configure the form's **Webhook** connection with POST, JSON and the displayed URL. Set the `X-R72-Thrive-Key` header in Thrive's webhook settings and map the three JSON keys `email`, `name` and `phone` to the form fields. Keep the key in the server-side webhook settings.

With a pilot email set, verify the webhook on a private test copy before editing the public form. Confirm the signed delivery in the WordPress queue and the lead and follow-up in Growth HQ. Clear the pilot address before publishing the public Webhook connection. Check the public form's success state and a delivered lead after switching. WordPress acknowledges a submission once it is saved locally. It retries Growth HQ delivery from the queue if the receiver is unavailable. The visitor can submit a valid email even when the phone needs review.

For Prop Invest UK capital-partner registration, add a distinct identifier such as `capital-partner` under Additional Thrive form in Lead Capture and set the same value in Relaunch72 as `R72_PIUK_WP_CAPITAL_FORM_ID`. Use its own webhook URL and key and map the same three JSON fields in Thrive. The capital-partner pilot email limits that form only. Clearing its identifier pauses capture and delivery for that form.

The first receiver uses the `piuk` CRM workspace and its configured starting stage. Set `R72_PIUK_WP_LEAD_SITE_ID`, `R72_PIUK_WP_LEAD_FORM_ID`, `R72_PIUK_WP_LEAD_ACTOR_USER_ID` for a dedicated active sales membership, and `R72_PIUK_WP_LEAD_SECRET`. Enter the same dedicated lead key in the plugin. Set a pilot email to restrict capture and delivery to one address.

WordPress queues the mapped enquiry before Thrive calls the connected API. The queue retries signed delivery with the same event ID. The Lead Capture page shows pending deliveries and review items. Acknowledged enquiries have their payload cleared. Unsent enquiries are kept so a paused or reinstalled plugin can resume deliveries after configuration is restored.

An enquiry with a valid email is saved to the CRM even when the typed phone needs review. The CRM normalises usable numbers and preserves the supplied value on the follow-up task. Thrive's browser validation and Brevo mapping are managed in Thrive. Confirm the field accepts the pilot numbers before enabling the module on the live form.

For a Thrive form that sends a plain-text phone field to Brevo, set **Thrive form element ID for phone formatting** to the public wrapper ID and use the flat HTML input name as the phone field path. The formatter converts usable UK and explicit international numbers before submitting the form. It applies to all submissions on that form and works with the CRM copy restricted to the pilot email. Clear the element ID to turn formatting off.

With the disposable WordPress harness running, run `node --test wordpress-plugin/test-harness/lead-capture-test.mjs`. Set `WP_E2E_BASE` for a different local port.
- `test-harness/` is a **disposable** WordPress Playground harness. Its mu-plugin exposes a token-protected test-control route and fakes image downloads; never install it on a real site.

## Disposable WordPress e2e

```bash
SEO_PLUGINS_DIR=/path/to/unzipped-seo-plugins wordpress-plugin/test-harness/boot.sh 9400   # wait for "Ready!"
cd orchestrator
WP_E2E_SCENARIO=standalone node --import ./test/windows-node24-shim.mjs --import tsx --test test/manual-wordpress-plugin.e2e.ts
```

Scenarios: `standalone`, `rank_math`, `yoast`, `hold` (both SEO plugins active), `lifecycle` (deactivate, reactivate, uninstall; run last because it removes plugin settings). `WP_VERSION=6.4 PHP_VERSION=7.4` boots the minimum supported versions.
