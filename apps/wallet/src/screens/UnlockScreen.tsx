import { useState } from 'react';
import { networkOf } from '@ripcord/core';
import { useWallet } from '../context/WalletContext';
import { identityForVault } from '../context/WalletContext';
import { wipeAllAppData } from '../lib/selfHeal';
import { truncate, Icon } from '../components/ui';
import { PinInput } from '../components/PinInput';
import {
  hasPinVault,
  pinLockedUntil,
  unlockWithPin,
  PinLockedError,
  WrongPinError,
} from '../lib/pin-lock';

/**
 * Lock screen shown when stored vault records exist but the in-memory keys
 * are gone (fresh page load / browser restart). By default keys are NEVER
 * persisted, so the user re-enters their 12-word recovery phrase to
 * re-derive the identity and reload balances, VTXOs, and proofs. When
 * the user has set a PIN, the phrase is stored encrypted on this device
 * behind it instead, and this screen asks for the 6-digit PIN.
 *
 * PIN unlock (fix 4, 2026-12-08): when the user has set a PIN, the phrase
 * is stored encrypted on this device behind it, and this screen asks for
 * the 6-digit PIN instead of the phrase. The phrase route stays as the
 * fallback, and a forgotten PIN never locks anyone out. The "never
 * stored" copy below is conditional: it is only true when no PIN is set.
 *
 * Design (2026-11-30, no-scroll rework): left-aligned like the rest of
 * the app, one clear hierarchy, the locked wallet named above the field,
 * a live word count, and one full-width strong orange primary. The whole
 * screen fits in one viewport with no scrolling, even at 360x640: the
 * paragraph and the note below the button said the same thing twice, so
 * they are merged into one short line, the field is two lines tall, the
 * gaps are 12px, and the recovery rows are compact. The old centred
 * layout, the blank unlabelled box, and the pale centred pill are gone.
 */
export function UnlockScreen({ onRecover }: { onRecover?: () => void }) {
  const wallet = useWallet();
  const [mnemonic, setMnemonic] = useState('');
  const [pin, setPin] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  // Which wallet is locked: the stored vault's own user address, not the
  // header identity (there is none while locked). Never hardcoded.
  const lockedVault = wallet.activeVault ?? wallet.vaults[0] ?? null;
  const lockedAddress = lockedVault?.userKeyDescriptor.address ?? '';
  const lockedNetwork = lockedVault ? networkOf(lockedVault) : 'regtest';
  const lockedNetLabel = lockedNetwork === 'signet' ? 'Signet' : 'Regtest';
  // PIN vault key: the wallet's x-only key, the same value the phrase
  // check below compares against (the descriptor public key's last 64
  // hex chars are the x-only key).
  const vaultKey = lockedVault
    ? String(lockedVault.userKeyDescriptor?.publicKey ?? '').replace(/^0x/, '').toLowerCase().slice(-64)
    : '';
  const pinSet = vaultKey ? hasPinVault(vaultKey) : false;
  // The PIN form shows first when a PIN is set; the phrase form is one
  // tap away, and a forgotten PIN never locks anyone out.
  const [usePin, setUsePin] = useState(pinSet);
  const wordCount = mnemonic.trim().split(/\s+/).filter(Boolean).length;

  const lostKeys = async () => {
    const confirmed = window.confirm(
      'Start over on this device?\n\n' +
      'This forgets the vault records stored here. Funds in a wallet whose 12-word phrase is truly lost cannot be recovered by anyone.\n\n' +
      'If you still have your phrase somewhere, cancel and enter it instead - or use "Recover wallet" below.',
    );
    if (!confirmed) return;
    setBusy(true);
    try {
      await wipeAllAppData();
    } finally {
      window.location.reload();
    }
  };

  // Verify a phrase against the stored vault keys and unlock with it.
  // Returns false when the phrase matches no stored vault. Shared by
  // the phrase path and the PIN path (the PIN decrypts to a phrase).
  const verifyAndSetIdentity = async (phrase: string): Promise<boolean> => {
    const { deriveIdentity } = await import('@ripcord/core/keys');
    const trimmed = phrase.trim().toLowerCase().replace(/\s+/g, ' ');
    // Real verification: the derived key must MATCH the stored vault's key.
    // (Deriving at the vault's index and comparing the index proves nothing,
    // that comparison was always true. The key itself is the proof.)
    const vaults = wallet.vaults;
    let matched: ReturnType<typeof deriveIdentity> | null = null;
    for (const v of vaults) {
      const id = deriveIdentity(trimmed, networkOf(v), v.userKeyIndex);
      const storedKey = String(v.userKeyDescriptor?.publicKey ?? '').replace(/^0x/, '').toLowerCase().slice(-64);
      if (storedKey && id.xOnly.toLowerCase() === storedKey) {
        matched = id;
        break;
      }
    }
    if (vaults.length > 0 && !matched) return false;
    wallet.setIdentity(matched ?? deriveIdentity(trimmed, networkOf(wallet.vaults[0]), 0));
    return true;
  };

  const unlock = async () => {
    // Validation on tap: the button stays enabled so the user gets an
    // answer instead of a dead control, and the error names the fix.
    if (wordCount < 12) {
      setError('Enter all 12 words of your recovery phrase first.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      const ok = await verifyAndSetIdentity(mnemonic);
      if (!ok) {
        // P0 UX 2026-11-30: the old copy pointed at "Recover wallet" on
        // "the previous screen", but Unlock renders instead of SetupGate,
        // so there was no previous screen and no Recover link. The link
        // below is the route the error names.
        setError('This phrase does not match the wallet stored on this device. Check each word, or use "Recover wallet" below.');
        return;
      }
      // Nudge PIN setup for wallets without one: the next refresh asks
      // for 6 digits instead of 12 words. Only a hint, never a block.
      if (vaultKey && !hasPinVault(vaultKey)) {
        void import('../lib/toasts').then(({ pushToast }) =>
          pushToast({
            title: 'Set a PIN to unlock faster',
            body: 'Settings → Security → Set up PIN unlock, and next time you only enter 6 digits.',
            tone: 'info',
          }),
        );
      }
    } catch (e) {
      setError('Could not unlock: ' + (e instanceof Error ? e.message : String(e)));
    } finally {
      setBusy(false);
    }
  };

  const unlockPin = async () => {
    if (!vaultKey) return;
    if (pin.length !== 6) {
      setError('Enter all 6 digits of your PIN first.');
      return;
    }
    const lockedUntil = pinLockedUntil(vaultKey);
    if (lockedUntil > 0) {
      setError(`Too many wrong PINs. Try again at ${new Date(lockedUntil).toLocaleTimeString()}.`);
      return;
    }
    setBusy(true);
    setError('');
    try {
      const phrase = await unlockWithPin(vaultKey, pin);
      const ok = await verifyAndSetIdentity(phrase);
      if (!ok) {
        setError('This PIN does not match the wallet stored on this device. Use your recovery phrase instead.');
        return;
      }
    } catch (e) {
      if (e instanceof PinLockedError) {
        setError(`Too many wrong PINs. Try again at ${new Date(e.lockedUntil).toLocaleTimeString()}.`);
      } else if (e instanceof WrongPinError) {
        setError(e.message);
      } else {
        setError('Could not unlock: ' + (e instanceof Error ? e.message : String(e)));
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="setup-gate auth-container unlock-screen">
      <p className="eyebrow unlock-eyebrow">
        <Icon name="shield" style={{ width: 14, height: 14 }} />
        Locked
      </p>
      <h2>Welcome back</h2>
      {lockedVault && lockedAddress && (
        <p className="unlock-vault">
          <span className="unlock-vault-name">Main Vault</span>
          <span aria-hidden="true">·</span>
          <span className="unlock-vault-addr">{truncate(lockedAddress, 6, 4)}</span>
          <span aria-hidden="true">·</span>
          <span>{lockedNetLabel}</span>
          {wallet.vaults.length > 1 && (
            <span>· Vault 1 of {wallet.vaults.length}</span>
          )}
        </p>
      )}
      <p className="auth-subtext">
        {usePin
          ? 'Your phrase is stored encrypted on this device behind your PIN. Only this device and your PIN can open it.'
          : pinSet
            ? 'Your phrase is stored encrypted on this device behind your PIN. Enter your 12 words instead, or go back to the PIN.'
            : 'Keys are never stored. Enter your 12 words to unlock.'}
      </p>
      {usePin ? (
        <>
          <div className="unlock-field">
            <PinInput
              id="unlock-pin"
              label="6-digit PIN"
              value={pin}
              onChange={value => { setPin(value); if (error) setError(''); }}
              disabled={busy}
              autoFocus
            />
          </div>
          {error && <p className="inline-error" role="alert">{error}</p>}
          <button
            type="button"
            className="test-pull unlock-primary"
            onClick={() => void unlockPin()}
            disabled={busy}
          >
            {busy ? 'Unlocking…' : 'Unlock with PIN'}
          </button>
        </>
      ) : (
        <>
          <div className="unlock-field">
            <div className="unlock-field-head">
              <label htmlFor="unlock-phrase">12-word recovery phrase</label>
              <span className={wordCount >= 12 ? 'unlock-count done' : 'unlock-count'} aria-live="polite">
                {wordCount} of 12 words
              </span>
            </div>
            <textarea
              id="unlock-phrase"
              className="unlock-textarea"
              value={mnemonic}
              onChange={e => setMnemonic(e.target.value)}
              placeholder="Enter your 12 words, separated by spaces"
              rows={2}
              disabled={busy}
              spellCheck={false}
              autoCapitalize="off"
              autoComplete="off"
              aria-label="Recovery phrase"
              aria-describedby="unlock-phrase-hint"
            />
            <p className="unlock-hint" id="unlock-phrase-hint">
              {wordCount >= 12
                ? 'All 12 words entered — tap Unlock wallet.'
                : 'Enter all 12 words to unlock.'}
            </p>
          </div>
          {error && <p className="inline-error" role="alert">{error}</p>}
          <button
            type="button"
            className="test-pull unlock-primary"
            onClick={() => void unlock()}
            disabled={busy}
          >
            {busy ? 'Unlocking…' : 'Unlock wallet'}
          </button>
        </>
      )}
      <div className="unlock-links">
        {usePin ? (
          <div className="unlock-row">
            <span>Forgot your PIN?</span>
            <button
              type="button"
              className="link-action"
              onClick={() => { setUsePin(false); setError(''); setPin(''); }}
              disabled={busy}
            >
              Use recovery phrase instead →
            </button>
          </div>
        ) : pinSet ? (
          <div className="unlock-row">
            <span>Remembered your PIN?</span>
            <button
              type="button"
              className="link-action"
              onClick={() => { setUsePin(true); setError(''); }}
              disabled={busy}
            >
              Use PIN instead →
            </button>
          </div>
        ) : null}
        {onRecover && (
          <div className="unlock-row">
            <span>Locked out with a different phrase?</span>
            <button
              type="button"
              className="link-action"
              onClick={onRecover}
              disabled={busy}
            >
              Recover wallet →
            </button>
          </div>
        )}
        <div className="unlock-row">
          <span>Phrase gone?</span>
          <button
            type="button"
            className="link-action unlock-startover"
            onClick={() => void lostKeys()}
            disabled={busy}
          >
            Start over on this device
          </button>
        </div>
      </div>
    </div>
  );
}
