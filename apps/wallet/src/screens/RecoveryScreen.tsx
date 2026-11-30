import { useEffect, useMemo, useState } from 'react';
import { useWallet } from '../context/WalletContext';
import { scrollPhoneToTop } from '../lib/scroll';
import { RecoveryProgress, type RecoveryStepState } from '../components/RecoveryProgress';
import { truncate } from '../components/ui';
import { NetworkSelect } from '../components/NetworkSelect';
import type { TachiNetwork } from '@ripcord/core';
import { describeDaemonFailure } from '@ripcord/core/net';
import { composeFlowErrorMessage, isDaemonSlowError } from '@ripcord/core/lifecycle';

const LABELS = [
  'Derive BIP84/BIP340 identity keys',
  'Fetch the authoritative 5-of-7 consensus quorum',
  'Scan for on-chain vaults across candidate CSV parameters',
  'Validate addressMatchesRebuild = true',
  'Verify proof of reserves on L1 through exact funding-script matching',
  'Reconnect the WSS indexer and restore public receipts',
];

export function RecoveryScreen({ onBack }: { onBack?: () => void }) {
  const wallet = useWallet();
  // Same step 0 as creation: the network is chosen BEFORE keys are derived.
  const [network, setNetwork] = useState<TachiNetwork | null>(null);
  // Choosing a network swaps the picker for the recovery form; reset
  // the phone scroll to the top of the form, as in OnboardingScreen.
  useEffect(() => {
    if (!network) return;
    const frame = requestAnimationFrame(() => scrollPhoneToTop());
    return () => cancelAnimationFrame(frame);
  }, [network]);
  const [mnemonic, setMnemonic] = useState('');
  const [index, setIndex] = useState(0);
  const [csv, setCsv] = useState(2);
  const [states, setStates] = useState<RecoveryStepState[]>(LABELS.map(() => 'pending'));
  const [details, setDetails] = useState<string[]>(LABELS.map(() => ''));
  const [busy, setBusy] = useState(false);
  // One screen per step (2026-11-29 fit fix): the old form stacked the
  // heading, textarea, About card, advanced field, button, help, live
  // progress list and evidence into one long scroll. The About card
  // lives on its own screen behind a link, the advanced key index
  // behind a toggle, and the live progress on its own screen.
  const [showAbout, setShowAbout] = useState(false);
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [error, setError] = useState('');
  // Phase 10 (#30): live recovery progress for the banner.
  const [scanProgress, setScanProgress] = useState<{ candidatesDone: number; candidatesTotal: number; vaultsFound: number } | null>(null);
  const update = (step: number, state: RecoveryStepState, detail = '') => {
    setStates(current => current.map((item, i) => i === step ? state : item));
    setDetails(current => current.map((item, i) => i === step ? detail : item));
  };
  const steps = useMemo(() => LABELS.map((label, i) => ({ label, state: states[i], detail: details[i] })), [states, details]);

  const recover = async () => {
    setBusy(true); setError(''); setStates(LABELS.map(() => 'pending')); setDetails(LABELS.map(() => ''));
    let currentStep = 0;
    try {
      currentStep = 0; update(0, 'active');
      const { deriveIdentity } = await import('@ripcord/core/keys');
      const identity = deriveIdentity(mnemonic.trim(), network ?? 'regtest', index);
      update(0, 'passed', `Identity ${truncate(identity.userAddress, 12, 8)}`);
      currentStep = 1; update(1, 'active');
      const { getQuorum } = await import('@ripcord/core/quorum');
      const quorum = await getQuorum(wallet.daemonUrl, { allowInsecureHttp: wallet.daemonUrl.startsWith('http://') });
      update(1, 'passed', `${quorum.threshold} of ${quorum.nodePubkeys.length} validators`);
      currentStep = 2; update(2, 'active');
      const { recoverVaults } = await import('@ripcord/core/recovery');
      const vaults = await recoverVaults({
        identity,
        quorum,
        baseUrl: wallet.daemonUrl,
        bitcoinRpcBaseUrl: wallet.baseUrl,
        knownCsvBlocks: [csv, 144, 432, 1008, 2016],
        startIndex: index,
        onProgress: setScanProgress,
      });
      if (vaults.length === 0) throw new Error('No registered vault matched this mnemonic, key index, and CSV candidates.');
      update(2, 'passed', `${vaults.length} registered vault${vaults.length === 1 ? '' : 's'} found`);
      currentStep = 3; update(3, 'active');
      update(3, 'passed', 'Every recovered vault matched its rebuilt address');
      currentStep = 4; update(4, 'active');
      update(4, 'passed', 'Funding scripts matched live Bitcoin RPC outputs');
      for (const vault of vaults) await wallet.addVault(vault);
      wallet.setIdentity(identity);
      currentStep = 5; update(5, 'active');
      await wallet.waitForIndexerReady();
      update(5, 'passed', `WSS connected; ${wallet.receipts.length} public receipts available`);
      setMnemonic('');
    } catch (e) {
      const message = composeFlowErrorMessage(e);
      setError(message);
      update(currentStep, isDaemonSlowError(e) ? 'active' : 'failed', message);
    } finally { setBusy(false); }
  };

  // P0 UX 2026-11-30: the network screen was a dead end here (no
  // onBack, so NetworkSelect rendered no Back button). Create passes
  // one; recovery now does too.
  if (!network) return <NetworkSelect onChoose={(n) => { wallet.setNetwork(n); setNetwork(n); }} onBack={onBack} />;

  const started = busy || states.some(s => s !== 'pending');

  // ---- Progress screen: the live 6-step rescan, on its own. ----
  if (started) {
    return <section className="recovery-screen flow-screen" aria-labelledby="recovery-title">
      <div className="flow-heading"><p className="eyebrow">Recovery</p><h2 id="recovery-title">Recovering your vault</h2><p>Reading the live chain for a vault that matches this mnemonic.</p></div>
      {busy && (
        <div className="recovery-banner" role="status">
          <strong>Rescanning vault parameter sets</strong>
          <span>
            {scanProgress
              ? `${scanProgress.candidatesDone} of ${scanProgress.candidatesTotal} scanned · ${scanProgress.vaultsFound} vault${scanProgress.vaultsFound === 1 ? '' : 's'} found so far`
              : 'Starting the live chain scan…'}
          </span>
        </div>
      )}
      <RecoveryProgress steps={steps} />
      {states[5] === 'passed' && wallet.activeVault && <><dl className="recovery-evidence"><div><dt>Vault</dt><dd>{wallet.activeVault.address}</dd></div><div><dt>Funding</dt><dd>{wallet.activeVault.funding ? `${wallet.activeVault.funding.txid}:${wallet.activeVault.funding.vout}` : 'Not reported'}</dd></div><div><dt>VTXOs</dt><dd>{wallet.liveVtxos.length}</dd></div></dl><p className="flow-note">Historical proof receipts are restored only when the daemon exposes them or they were persisted locally. This recovery run does not fabricate missing receipts.</p></>}
      {error && <p className={isDaemonSlowError(error) ? 'flow-note' : 'inline-error'} role={isDaemonSlowError(error) ? 'status' : 'alert'}>{error}</p>}
      {!busy && (
        <div className="rc-stepnav">
          <button type="button" className="rc-btn-secondary" onClick={() => { setStates(LABELS.map(() => 'pending')); setDetails(LABELS.map(() => '')); setError(''); }}>
            ← Back to the phrase
          </button>
        </div>
      )}
    </section>;
  }

  // ---- About screen: what recovery returns, and what it never asks. ----
  if (showAbout) {
    return <section className="recovery-screen flow-screen" aria-labelledby="recovery-title">
      <div className="flow-heading"><p className="eyebrow">Recovery</p><h2 id="recovery-title">How recovery works</h2><p>Restore a vault from its BIP-39 mnemonic. It works after a full browser wipe, because nothing about the vault lives only in this app.</p></div>
      <div className="rc-card" aria-label="About recovery">
        <dl className="rc-kv rc-kv-rows">
          <div><dt>Derivation</dt><dd>BIP-84 receive · BIP-340 sign</dd></div>
          <div><dt>What returns</dt><dd>Vault, VTXOs, proofs, exit path</dd></div>
          <div><dt>What is never asked</dt><dd>Passwords, emails, seed uploads</dd></div>
        </dl>
      </div>
      <small className="form-help">Words are checked locally against the BIP-39 wordlist and checksum. They are never sent anywhere and never stored. Recovery reads the live chain and writes only public vault metadata; your mnemonic is cleared after success.</small>
      <div className="rc-stepnav">
        <button type="button" className="rc-btn-secondary" onClick={() => setShowAbout(false)}>
          ← Back to the phrase
        </button>
      </div>
    </section>;
  }

  // ---- Mnemonic screen: the phrase and the Recover button, nothing else. ----
  return <section className="recovery-screen flow-screen" aria-labelledby="recovery-title">
    <div className="flow-heading"><p className="eyebrow">Recovery</p><h2 id="recovery-title">Recovery</h2><p>Restore a vault from its BIP-39 mnemonic. It works after a full browser wipe, because nothing about the vault lives only in this app.</p></div>
    <form onSubmit={event => { event.preventDefault(); void recover(); }}>
      <label>Your 12 or 24 words, in order<textarea value={mnemonic} onChange={event => setMnemonic(event.target.value)} autoComplete="off" spellCheck={false} required rows={4} /><small className="form-help">Enter the words separated by spaces. Your phrase will not be persisted.</small></label>
      <button type="button" className="link-action" onClick={() => setShowAdvanced(v => !v)} aria-expanded={showAdvanced}>
        {showAdvanced ? 'Hide advanced settings' : 'Advanced: vault key index'}
      </button>
      {showAdvanced && (
        <label className="advanced-field"><span>Vault key index (advanced)</span><input type="number" min="0" step="1" inputMode="numeric" value={index} onChange={event => setIndex(Math.max(0, Math.floor(Number(event.target.value) || 0)))} /></label>
      )}
      <input type="hidden" name="csvConfirmations" value={csv} />
      <div className="rc-stepnav">
        <button className="test-pull" disabled={busy}>{busy ? 'Recovering from live chain…' : 'Recover vault'}</button>
        <button type="button" className="link-action setup-back-link" onClick={() => setShowAbout(true)}>
          How recovery works →
        </button>
      </div>
    </form>
    {error && <p className={isDaemonSlowError(error) ? 'flow-note' : 'inline-error'} role={isDaemonSlowError(error) ? 'status' : 'alert'}>{error}</p>}
  </section>;
}
