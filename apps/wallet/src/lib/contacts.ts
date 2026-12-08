/**
 * Payment-request contacts (fix 5).
 *
 * A small contacts list stored only on this device, in localStorage,
 * following the `recipients.ts` pattern: convenience data only (a name
 * and a P2TR address), never keys, never balance state, never sent to
 * any server. There is no sync and no custodial copy.
 *
 * Why a contact matters for a request: the native protocol does not
 * name the payer, so the contact is the person the user is asking, kept
 * for their own tracking. The second map below links a created request
 * ID to the contact it was asked of, so the wallet can later check the
 * daemon's `payer` field against the expected contact and say whether
 * the expected person paid. If storage is cleared the labels vanish;
 * every request itself stays on chain and re-lists from the daemon.
 */

export interface ContactEntry {
  /** Display name, as the user typed it. */
  name: string;
  /** The contact's user P2TR address (bech32m). */
  address: string;
  createdAt: number;
}

export interface RequestContactLabel {
  /** Lowercase hex request ID. */
  requestId: string;
  contactName: string;
  contactAddress: string;
  createdAt: number;
}

const CONTACTS_KEY = 'ripcord:payment-request-contacts';
const LABELS_KEY = 'ripcord:payment-request-labels';

function loadList<T>(key: string, isEntry: (item: unknown) => item is T): T[] {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(isEntry);
  } catch {
    return [];
  }
}

function persistList(key: string, entries: unknown[]): void {
  try {
    localStorage.setItem(key, JSON.stringify(entries));
  } catch {
    // Storage full or unavailable: contacts are best-effort.
  }
}

function isContactEntry(item: unknown): item is ContactEntry {
  if (!item || typeof item !== 'object') return false;
  const record = item as Record<string, unknown>;
  return (
    typeof record.name === 'string' &&
    record.name.trim().length > 0 &&
    typeof record.address === 'string' &&
    record.address.trim().length > 0
  );
}

function isRequestLabel(item: unknown): item is RequestContactLabel {
  if (!item || typeof item !== 'object') return false;
  const record = item as Record<string, unknown>;
  return (
    typeof record.requestId === 'string' &&
    record.requestId.length > 0 &&
    typeof record.contactName === 'string' &&
    typeof record.contactAddress === 'string'
  );
}

export function loadContacts(): ContactEntry[] {
  return loadList(CONTACTS_KEY, isContactEntry);
}

export function saveContact(name: string, address: string): void {
  const trimmedName = name.trim();
  const trimmedAddress = address.trim();
  if (!trimmedName || !trimmedAddress) return;
  const entries = loadList(CONTACTS_KEY, isContactEntry).filter(item => item.address !== trimmedAddress);
  entries.unshift({ name: trimmedName, address: trimmedAddress, createdAt: Date.now() });
  persistList(CONTACTS_KEY, entries);
}

export function removeContact(address: string): void {
  persistList(
    CONTACTS_KEY,
    loadList(CONTACTS_KEY, isContactEntry).filter(item => item.address !== address),
  );
}

export function loadRequestLabels(): RequestContactLabel[] {
  return loadList(LABELS_KEY, isRequestLabel);
}

export function requestLabelFor(requestId: string): RequestContactLabel | undefined {
  const wanted = requestId.toLowerCase();
  return loadList(LABELS_KEY, isRequestLabel).find(item => item.requestId.toLowerCase() === wanted);
}

export function saveRequestLabel(label: RequestContactLabel): void {
  const requestId = label.requestId.toLowerCase();
  if (!requestId) return;
  const entries = loadList(LABELS_KEY, isRequestLabel).filter(item => item.requestId.toLowerCase() !== requestId);
  entries.unshift({ ...label, requestId, createdAt: Date.now() });
  persistList(LABELS_KEY, entries);
}
