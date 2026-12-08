import { useEffect, useState } from 'react';
import { useWallet } from '../context/WalletContext';
import { PinInput } from '../components/PinInput';
import {
  changePin,
  hasPinVault,
  removePin,
  setupPin,
  unlockWithPin,
  PinLockedError,
  WrongPinError,
} from '../lib/pin-lock';
import { copyAddressAndAutoClear } from '../lib/clipboard';

/**
 * Security screen (fixes 4 and 5, 2026-12-08): PIN unlock management
 * and the seed phrase reveal.
 *
 * The PIN is the only gate for the reveal: without a PIN set, the
 * screen asks the user to set one first. With a PIN set, the reveal
 * asks for it again, verifies it by decrypting the stored phrase and
 * checking the derived key against the unlocked identity, and only
 * then shows the 12 words. The words live in component state only;
 * leaving this screen unmounts it and the words are gone.
 *
 * Honest copy: with a PIN set, the phrase is stored encrypted on this
 * device behind the PIN. Anyone with the PIN and the device can open
 * the wallet, and the phrase is the ultimate recovery if the PIN is
 * forgotten.
 */
export function SecurityScreen() {
  const wallet = useWallet();
  const identity = wallet.identity;
  const [mode, setMode] = useState<'idle' | 'setup' | 'change' | 'remove' | 'reveal'>('idle');
  const [pinSet, setPinSet] = useState(() => (identity ? hasPinVault(identity.xOnly) : false));
  const [currentPin, setCurrentPin] = useState('');
  const [pin, setPin] = useState('');
  const [pinConfirm, setPinConfirm] = useState('');
  const [revealed, setRevealed] = useState<{ owner: string; words: string[] } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [note, setNote] = useState('');
  const [copied, setCopied] = useState(false);

  // The phrase and PIN form state belong to one wallet: when the
  // unlocked identity changes, nothing from the previous wallet may
  // survive on screen (audit fix). The effect also runs on mount,
  // where it recomputes the same initial values. The effect alone
  // clears only after the render commits, so the revealed words also
  // carry their owner's key and render only when it matches the
  // identity on screen (re-audit fix): no frame can show the old
  // wallet's phrase after a switch.
  const identityKey = identity?.xOnly ?? null;
  useEffect(() => {
    setRevealed(null);
    setCurrentPin('');
    setPin('');
    setPinConfirm('');
    setError('');
    setNote('');
    setCopied(false);
    setPinSet(identityKey ? hasPinVault(identityKey) : false);
  }, [identityKey]);

  if (!identity) {
    return (
      <div className="rc-card flat">
        <p className="rc-card-sub">Unlock the wallet first, then manage security.</p>
      </div>
    );
  }

  // Only the current wallet's revealed words may render or copy.
  const shownWords = revealed && revealed.owner === identity.xOnly ? revealed.words : null;

  const vaultKey = identity.xOnly;

  const resetForm = () => {
    setCurrentPin('');
    setPin('');
    setPinConfirm('');
    setError('');
    setNote('');
  };

  const toMode = (next: typeof mode) => {
    resetForm();
    setRevealed(null);
    setCopied(false);
    setMode(next);
  };

  const pinError = (e: unknown): string => {
    if (e instanceof PinLockedError) {
      return `Too many wrong PINs. Try again at ${new Date(e.lockedUntil).toLocaleTimeString()}.`;
    }
    if (e instanceof WrongPinError) return e.message;
    return e instanceof Error ? e.message : String(e);
  };

  const savePin = async () => {
    if (pin.length !== 6 || pinConfirm.length !== 6) {
      setError('Enter all 6 digits in both fields.');
      return;
    }
    if (pin !== pinConfirm) {
      setError('The two PINs do not match. Enter the same 6 digits twice.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      await setupPin(vaultKey, identity.mnemonic, pin);
      setPinSet(true);
      setNote('PIN set. After a refresh, unlock with 6 digits instead of 12 words.');
      setMode('idle');
      resetForm();
    } catch (e) {
      setError(pinError(e));
    } finally {
      setBusy(false);
    }
  };

  const saveChangedPin = async () => {
    if (currentPin.length !== 6 || pin.length !== 6 || pinConfirm.length !== 6) {
      setError('Enter all 6 digits in every field.');
      return;
    }
    if (pin !== pinConfirm) {
      setError('The two new PINs do not match. Enter the same 6 digits twice.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      await changePin(vaultKey, currentPin, pin);
      setNote('PIN changed.');
      setMode('idle');
      resetForm();
    } catch (e) {
      setError(pinError(e));
    } finally {
      setBusy(false);
    }
  };

  const doRemovePin = async () => {
    if (currentPin.length !== 6) {
      setError('Enter your current 6-digit PIN first.');
      return;
    }
    if (!window.confirm('Remove the PIN?\n\nAfter this, a refresh asks for the full 12-word phrase again.')) return;
    setBusy(true);
    setError('');
    try {
      await removePin(vaultKey, currentPin);
      setPinSet(false);
      setNote('PIN removed. A refresh asks for the full phrase again.');
      setMode('idle');
      resetForm();
    } catch (e) {
      setError(pinError(e));
    } finally {
      setBusy(false);
    }
  };

  const reveal = async () => {
    if (currentPin.length !== 6) {
      setError('Enter your 6-digit PIN first.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      const phrase = await unlockWithPin(vaultKey, currentPin);
      // The PIN is proven by the decrypt, and the decrypted phrase must
      // derive this wallet's key: a blob for another wallet proves nothing.
      const { deriveIdentity } = await import('@ripcord/core/keys');
      const derived = deriveIdentity(
        phrase.trim().toLowerCase().replace(/\s+/g, ' '),
        identity.network,
        identity.userKeyDescriptor.index,
      );
      if (derived.xOnly.toLowerCase() !== identity.xOnly.toLowerCase()) {
        setError('This PIN does not match this wallet.');
        return;
      }
      setRevealed({ owner: identity.xOnly, words: phrase.trim().split(/\s+/).filter(Boolean) });
      setCurrentPin('');
    } catch (e) {
      setError(pinError(e));
    } finally {
      setBusy(false);
    }
  };

  const copyPhrase = () => {
    // Copy the phrase that was just decrypted and verified, not the
    // context mnemonic (audit fix): the displayed words and the copied
    // words come from the same verified value, and only when they
    // belong to the wallet on screen (re-audit fix).
    if (!shownWords) return;
    const phrase = shownWords.join(' ');
    void copyAddressAndAutoClear(phrase, () => {
      void import('../lib/toasts').then(({ pushToast }) =>
        pushToast({
          title: 'Clipboard cleared',
          body: 'The copied phrase was removed from the clipboard after 60 seconds.',
          tone: 'info',
        }),
      );
    });
    setCopied(true);
    window.setTimeout(() => setCopied(false), 2000);
  };

  return (
    <div>
      <div className="rc-card flat" aria-label="PIN unlock">
        <div className="rc-card-head">
          <h3>PIN unlock</h3>
          <span>{pinSet ? 'On' : 'Off'}</span>
        </div>
        <p className="rc-card-sub">
          {pinSet
            ? 'Your phrase is stored encrypted on this device behind your PIN. After a refresh, unlock with 6 digits instead of 12 words. Anyone with the PIN and this device can open the wallet.'
            : 'Set a 6-digit PIN so the next unlock after a refresh asks for 6 digits instead of the full 12-word phrase. Your phrase is then stored encrypted on this device behind the PIN.'}
        </p>
        {note && <p className="flow-note" role="status">{note}</p>}
        {mode === 'idle' && (
          <div style={{ display: 'grid', gap: 8 }}>
            {!pinSet && (
              <button type="button" className="rc-btn-secondary" onClick={() => toMode('setup')} disabled={busy}>
                Set up PIN unlock
              </button>
            )}
            {pinSet && (
              <>
                <button type="button" className="rc-btn-secondary" onClick={() => toMode('change')} disabled={busy}>
                  Change PIN
                </button>
                <button type="button" className="rc-btn-secondary" onClick={() => toMode('remove')} disabled={busy}>
                  Remove PIN
                </button>
              </>
            )}
          </div>
        )}
        {mode === 'setup' && (
          <div style={{ display: 'grid', gap: 10 }}>
            <PinInput id="security-pin" label="New 6-digit PIN" value={pin} onChange={value => { setPin(value); if (error) setError(''); }} disabled={busy} autoFocus />
            <PinInput id="security-pin-confirm" label="Repeat the PIN" value={pinConfirm} onChange={value => { setPinConfirm(value); if (error) setError(''); }} disabled={busy} />
            {error && <p className="inline-error" role="alert">{error}</p>}
            <div style={{ display: 'flex', gap: 8 }}>
              <button type="button" className="test-pull" onClick={() => void savePin()} disabled={busy}>
                {busy ? 'Saving…' : 'Save PIN'}
              </button>
              <button type="button" className="rc-btn-secondary" onClick={() => toMode('idle')} disabled={busy}>
                Cancel
              </button>
            </div>
          </div>
        )}
        {mode === 'change' && (
          <div style={{ display: 'grid', gap: 10 }}>
            <PinInput id="security-pin-current" label="Current PIN" value={currentPin} onChange={value => { setCurrentPin(value); if (error) setError(''); }} disabled={busy} autoFocus />
            <PinInput id="security-pin-new" label="New 6-digit PIN" value={pin} onChange={value => { setPin(value); if (error) setError(''); }} disabled={busy} />
            <PinInput id="security-pin-new-confirm" label="Repeat the new PIN" value={pinConfirm} onChange={value => { setPinConfirm(value); if (error) setError(''); }} disabled={busy} />
            {error && <p className="inline-error" role="alert">{error}</p>}
            <div style={{ display: 'flex', gap: 8 }}>
              <button type="button" className="test-pull" onClick={() => void saveChangedPin()} disabled={busy}>
                {busy ? 'Saving…' : 'Change PIN'}
              </button>
              <button type="button" className="rc-btn-secondary" onClick={() => toMode('idle')} disabled={busy}>
                Cancel
              </button>
            </div>
          </div>
        )}
        {mode === 'remove' && (
          <div style={{ display: 'grid', gap: 10 }}>
            <PinInput id="security-pin-remove" label="Current PIN" value={currentPin} onChange={value => { setCurrentPin(value); if (error) setError(''); }} disabled={busy} autoFocus />
            {error && <p className="inline-error" role="alert">{error}</p>}
            <div style={{ display: 'flex', gap: 8 }}>
              <button type="button" className="test-pull" onClick={() => void doRemovePin()} disabled={busy}>
                {busy ? 'Removing…' : 'Remove PIN'}
              </button>
              <button type="button" className="rc-btn-secondary" onClick={() => toMode('idle')} disabled={busy}>
                Cancel
              </button>
            </div>
          </div>
        )}
      </div>

      <div className="rc-card" aria-label="Seed phrase">
        <div className="rc-card-head">
          <h3>Seed phrase</h3>
        </div>
        <p className="rc-card-sub">
          Your 12 words, whenever you need them. Never share them with anyone.
        </p>
        {!pinSet && mode !== 'setup' && (
          <p className="flow-note" role="status">
            Set up a PIN first to view your seed phrase here.
          </p>
        )}
        {shownWords === null && pinSet && mode !== 'reveal' && (
          <button type="button" className="rc-btn-secondary" onClick={() => toMode('reveal')} disabled={busy}>
            View seed phrase
          </button>
        )}
        {mode === 'reveal' && shownWords === null && (
          <div style={{ display: 'grid', gap: 10 }}>
            <PinInput id="security-reveal-pin" label="Enter your PIN to view the phrase" value={currentPin} onChange={value => { setCurrentPin(value); if (error) setError(''); }} disabled={busy} autoFocus />
            {error && <p className="inline-error" role="alert">{error}</p>}
            <div style={{ display: 'flex', gap: 8 }}>
              <button type="button" className="test-pull" onClick={() => void reveal()} disabled={busy}>
                {busy ? 'Checking…' : 'Show phrase'}
              </button>
              <button type="button" className="rc-btn-secondary" onClick={() => toMode('idle')} disabled={busy}>
                Cancel
              </button>
            </div>
          </div>
        )}
        {shownWords !== null && (
          <div style={{ display: 'grid', gap: 10 }}>
            <div className="mnemonic-chip-grid" aria-label="Recovery phrase words">
              {shownWords.map((word, i) => (
                <div key={i} className="mnemonic-chip">
                  <span className="chip-idx">{String(i + 1).padStart(2, '0')}</span>
                  <span className="chip-word">{word}</span>
                </div>
              ))}
            </div>
            <p className="inline-error" role="alert">
              Never share these words. Anyone with them can take your wallet.
            </p>
            <div style={{ display: 'flex', gap: 8 }}>
              <button type="button" className="rc-btn-secondary" onClick={copyPhrase}>
                {copied ? 'Copied!' : 'Copy phrase'}
              </button>
              <button
                type="button"
                className="rc-btn-secondary"
                onClick={() => { setRevealed(null); setMode('idle'); }}
              >
                Hide
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
