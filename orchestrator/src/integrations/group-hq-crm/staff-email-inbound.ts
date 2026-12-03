/**
 * A customer's reply to a staff email, as Postmark's inbound webhook posts it (0164).
 *
 * The webhook is a brand's own stored connection address (0157), so the workspace is the authenticated source's, never
 * anything in the email. This module only reads the payload: which provider message it is, who it is from and to, its
 * text, and the Message-IDs it names in In-Reply-To and References. Matching is done by 0164 ghq_email_inbound_record in
 * the database, under that workspace: an email is attached to a lead only by a reference to one of the brand's own staff
 * emails (staffEmailMessageId), addressed to that email's sender and sent from the address it went to.
 */
import { createHash } from 'node:crypto';

/** Postmark inbound payloads have no RecordType; they carry MessageStream 'inbound' and the parsed addresses. */
export function isPostmarkInbound(payload: unknown): boolean {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return false;
  const value = payload as Record<string, unknown>;
  return value.RecordType === undefined && value.MessageStream === 'inbound'
    && (typeof value.From === 'string' || (typeof value.FromFull === 'object' && value.FromFull !== null));
}

export interface StaffInboundEmail {
  readonly providerInboundId: string;
  readonly rfcMessageId: string | null;
  readonly from: string;
  readonly fromName: string | null;
  readonly recipients: readonly string[];
  readonly subject: string | null;
  readonly body: string;
  readonly attachments: number;
  readonly refs: readonly string[];
  readonly receivedAt: string;
  readonly payloadHash: Buffer;
}

const PROVIDER_ID = /^[A-Za-z0-9._:-]{1,200}$/u;
const ADDRESS = /^[^\s@<>()",;]{1,200}@[a-z0-9.-]{1,253}$/u;
const MAX_REFS = 50, MAX_RECIPIENTS = 50;

const str = (value: unknown, max: number): string | null =>
  typeof value === 'string' && value.trim() !== '' ? value.trim().slice(0, max) : null;
const address = (value: unknown): string | null => {
  const raw = str(value, 320)?.toLowerCase() ?? null;
  return raw && ADDRESS.test(raw) ? raw : null;
};
/** Addresses in "Name <a@b>, c@d" form (Postmark's To and Cc strings), as a fallback to ToFull / CcFull. */
const addressesIn = (value: unknown): string[] => {
  const text = typeof value === 'string' ? value : '';
  return [...text.matchAll(/<([^<>\s]+@[^<>\s]+)>|([^\s<>,;"]+@[^\s<>,;"]+)/gu)]
    .map(m => address(m[1] ?? m[2])).filter((a): a is string => a !== null);
};
const fullAddresses = (value: unknown): string[] =>
  Array.isArray(value) ? value.map(entry => address((entry as { Email?: unknown } | null)?.Email)).filter((a): a is string => a !== null) : [];

/** The Message-IDs in an In-Reply-To or References header: every <...> token, lower-cased, without brackets. */
export function messageIdsIn(value: string | null | undefined): string[] {
  return [...(value ?? '').matchAll(/<([^<>\s]{3,998})>/gu)].map(m => m[1]!.toLowerCase());
}

/**
 * The reply as 0164 records it, or null when it is not a readable Postmark inbound message (no provider id or no sender
 * address): such a payload is answered without recording anything.
 */
export function readPostmarkInbound(payload: unknown, rawBody: Uint8Array, now: () => number = Date.now): StaffInboundEmail | null {
  if (!isPostmarkInbound(payload)) return null;
  const value = payload as Record<string, unknown>;
  const providerInboundId = str(value.MessageID, 200);
  const from = address((value.FromFull as { Email?: unknown } | null)?.Email) ?? addressesIn(value.From)[0] ?? null;
  if (!providerInboundId || !PROVIDER_ID.test(providerInboundId) || !from) return null;
  const headers = new Map<string, string>();
  if (Array.isArray(value.Headers)) {
    for (const header of value.Headers as { Name?: unknown; Value?: unknown }[]) {
      const name = typeof header?.Name === 'string' ? header.Name.trim().toLowerCase() : '';
      if (name && typeof header.Value === 'string' && !headers.has(name)) headers.set(name, header.Value.slice(0, 20_000));
    }
  }
  const refs = [...new Set([...messageIdsIn(headers.get('in-reply-to')), ...messageIdsIn(headers.get('references'))])]
    .slice(-MAX_REFS);
  const rfc = messageIdsIn(headers.get('message-id'))[0] ?? null;
  const recipients = [...new Set([...fullAddresses(value.ToFull), ...fullAddresses(value.CcFull), ...addressesIn(value.To),
    ...addressesIn(value.Cc), ...[address(value.OriginalRecipient)].filter((a): a is string => a !== null)])].slice(0, MAX_RECIPIENTS);
  const stripped = typeof value.StrippedTextReply === 'string' ? value.StrippedTextReply.trim() : '';
  const text = typeof value.TextBody === 'string' ? value.TextBody.trim() : '';
  const date = typeof value.Date === 'string' ? Date.parse(value.Date) : Number.NaN;
  const at = Number.isFinite(date) && date <= now() + 300_000 ? date : now();
  const fromName = str((value.FromFull as { Name?: unknown } | null)?.Name, 200) ?? str(value.FromName, 200);
  return {
    providerInboundId, rfcMessageId: rfc ? `<${rfc}>` : null, from, fromName, recipients,
    subject: str(value.Subject, 300), body: (stripped || text).slice(0, 10_000),
    attachments: Array.isArray(value.Attachments) ? Math.min(value.Attachments.length, 1000) : 0,
    refs, receivedAt: new Date(at).toISOString(), payloadHash: createHash('sha256').update(rawBody).digest(),
  };
}
