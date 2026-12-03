import { useCallback, useSyncExternalStore } from 'react';

/**
 * Eye toggle: hide every money amount on the home screen behind ••••••.
 *
 * Same pattern as the display-unit preference in lib/format.ts: module
 * state, persisted to localStorage, broadcast with a CustomEvent so every
 * component showing an amount re-renders together. The preference is read
 * back on load, so a hidden balance stays hidden when the wallet reopens.
 * Nothing here hides labels, the Sentinel line, or the Send/Receive
 * buttons: only money amounts are masked.
 */

const KEY = 'ripcord:balance-hidden';
export const HIDDEN_AMOUNT = '••••••';

function readStored(): boolean {
  try {
    return localStorage.getItem(KEY) === '1';
  } catch {
    return false;
  }
}

let hidden: boolean = readStored();

export function getBalanceHidden(): boolean {
  return hidden;
}

export function setBalanceHidden(value: boolean): void {
  hidden = value;
  try {
    localStorage.setItem(KEY, value ? '1' : '0');
  } catch {
    // best effort: the toggle still works for this session
  }
  try {
    window.dispatchEvent(new CustomEvent('ripcord:balance-hidden-changed'));
  } catch {
    // best effort
  }
}

function subscribe(onChange: () => void): () => void {
  // Another tab changing the preference re-reads it from storage.
  const onStorage = () => {
    hidden = readStored();
    onChange();
  };
  window.addEventListener('ripcord:balance-hidden-changed', onChange);
  window.addEventListener('storage', onStorage);
  return () => {
    window.removeEventListener('ripcord:balance-hidden-changed', onChange);
    window.removeEventListener('storage', onStorage);
  };
}

/** Shared eye state: every amount on home reads this one value. */
export function useBalanceHidden(): [boolean, (value: boolean) => void] {
  const value = useSyncExternalStore(subscribe, getBalanceHidden, getBalanceHidden);
  const set = useCallback((next: boolean) => setBalanceHidden(next), []);
  return [value, set];
}
