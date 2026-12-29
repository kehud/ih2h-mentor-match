import { Timestamp } from 'firebase-admin/firestore';

// Only trusted maintenance can add a rules-readable receipt. Never dispatch the archive.
export function verifiedReceipt(record) {
  if (record?.kind !== 'mentor' || record.dispatchable !== false || !record.recipientUid
    || typeof record.history !== 'string') return;
  let history;
  try { history = JSON.parse(record.history); } catch { return; }
  const fields = history?.fields;
  const receipt = record.sentReceipt;
  if (history?.type !== 'map' || !fields || receipt?.state !== 'sent'
    || (fields.recipientUid ?? fields.reservedUid) !== record.recipientUid) return;
  for (const key of ['state', 'mentorKey', 'menteeUid', 'recipient', 'messageId', 'sender']) {
    if (typeof receipt[key] !== 'string' || !receipt[key] || receipt[key] !== fields[key]) return;
  }
  for (const key of ['assignedAt', 'invitedAt']) {
    const value = fields[key];
    if (!(receipt[key] instanceof Timestamp) || value?.type !== 'timestamp'
      || value.seconds !== receipt[key].seconds || value.nanoseconds !== receipt[key].nanoseconds) return;
  }
  return receipt;
}
