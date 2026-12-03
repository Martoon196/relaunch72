/**
 * 0161 migration identity: one-to-one staff email through a brand's own email connection
 * (src/integrations/group-hq-crm/staff-email.ts).
 *
 * Code built with this file treats staff email as absent while 0161 is pending: senderBind and staffEmailStatus answer
 * 503 'staff_email_unavailable', a staff message stays queued, the sweeper does nothing, and everything from 0160 works
 * unchanged. The order is this build on every service and worker first, then apply 0161. A 160-file build that contains
 * the successor bridge in runtime-readiness.ts stays ready after the exact 0161. If another branch lands a 0161 first,
 * rename the .sql file, update the filename here, re-pin the checksum and re-run the migration contract and readiness tests.
 */
export const GROUP_HQ_STAFF_EMAIL_MIGRATION = '0161_group_hq_staff_email.sql';
export const GROUP_HQ_STAFF_EMAIL_CHECKSUM = '1ae2d86a3e23398c9462efba0ee10dbf9dd9284b49e4ac69d12cb74b8923499c';

/**
 * 0162 migration identity: staff email never re-sends a message the provider may already have (handover, confirm-only
 * lookups, review after 24 hours), and a verified outbound bounce suppresses the contact (ghq_email_bounce_record).
 * The order is 0162 first, then this build: a 161-file build that contains the successor bridge in runtime-readiness.ts
 * stays ready after the exact 0162 (its unknown answers become unconfirmed and are only looked up). If another branch
 * lands a 0162 first, rename the .sql file, update the filename here, re-pin the checksum and re-run the migration
 * contract and readiness tests.
 */
export const GROUP_HQ_STAFF_EMAIL_CONFIRM_MIGRATION = '0162_group_hq_staff_email_confirm.sql';
export const GROUP_HQ_STAFF_EMAIL_CONFIRM_CHECKSUM = 'f57f541d77f720ad15fb046307ce2188da2e39ae526597022b6ed7b160692ed3';
