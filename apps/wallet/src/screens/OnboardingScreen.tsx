import { useEffect, useRef, useState } from 'react';
import { generateMnemonic } from 'bip39';
import { useWallet } from '../context/WalletContext';
import { scrollPhoneToTop } from '../lib/scroll';
import { FaucetModal } from '../components/FaucetModal';
import { readSavedDepositTxid, writeSavedDepositTxid, clearSavedDepositTxid } from '../lib/depositResume';
import { truncate, L1Txid, explorerTxUrl } from '../components/ui';
import { NetworkSelect } from '../components/NetworkSelect';
import { SetupProgressStrip } from '../components/SetupProgressStrip';
import { getActiveNetwork, bitcoinRpcUrl, networkLabel } from '../lib/network-state';
import type { TachiNetwork } from '@ripcord/core';
import { describeDaemonFailure } from '@ripcord/core/net';
import { composeFlowErrorMessage, isDaemonSlowError } from '@ripcord/core/lifecycle';
import { DEFAULT_VAULT_DEPOSIT_SATS } from '@ripcord/core/deposit';

type FlowState = 'ready' | 'depositing' | 'confirming-deposit' | 'minting' | 'registering' | 'complete' | 'error';

export function OnboardingScreen({ onEnterWallet, onBackToIntro, onRecover }: { onEnterWallet?: () => void; onBackToIntro?: () => void; onRecover?: () => void }) {
  const wallet = useWallet();
  // Step 0 (user-mandated): the network is chosen BEFORE any key material
  // exists and is stamped on the identity + vault at creation.
  const [network, setNetwork] = useState<TachiNetwork | null>(null);
  // Choosing a network swaps the network picker for the create form.
  // The phone's scroll area keeps the picker's scrollTop otherwise, so
  // the form would land mid-page at the advanced fields. Reset to the
  // top of the form on the next paint.
  useEffect(() => {
    if (!network) return;
    const frame = requestAnimationFrame(() => scrollPhoneToTop());
    return () => cancelAnimationFrame(frame);
  }, [network]);
  const [mnemonic, setMnemonic] = useState('');
  const [index, setIndex] = useState(0);
  const [csv, setCsv] = useState(2);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [copied, setCopied] = useState(false);
  // Phase 9 (#18): hide/reveal + 3-word backup challenge for generated phrases.
  const [phraseHidden, setPhraseHidden] = useState(false);
  const [generatedInSession, setGeneratedInSession] = useState(false);
  const [challenge, setChallenge] = useState<Array<{ position: number; answer: string }>>([]);
  const [challengeInput, setChallengeInput] = useState<string[]>(['', '', '']);
  const challengePassed = challenge.length > 0 && challenge.every((entry, i) =>
    challengeInput[i].trim().toLowerCase() === entry.answer.toLowerCase());
  const [faucet, setFaucet] = useState(false);
  const [flow, setFlow] = useState<FlowState>('ready');
  // One screen per create step (2026-11-29 fit fix): the old form stacked
  // the progress card, heading, textarea, chip grid, challenge, vault
  // card, advanced fields and button into one 2,400px scroll. Each step
  // below is its own screen; `stepView` is only an explicit Back/Next
  // override, otherwise the step is derived from real state.
  const [stepView, setStepView] = useState<'write' | 'confirm' | 'challenge' | 'vault' | null>(null);
  // Advanced settings live on their own screen behind a link, not
  // stacked under the vault card.
  const [showAdvanced, setShowAdvanced] = useState(false);
  const savedDepositTxid = readSavedDepositTxid(wallet.activeVault);
  const [depositTxid, setDepositTxid] = useState(() => savedDepositTxid ?? '');
  const [depositConfirmations, setDepositConfirmations] = useState(0);
  const pendingFaucetTxid = wallet.identity ? localStorage.getItem(`ripcord:faucet:${wallet.identity.l1Address}`) : null;
  const vaultReady = Boolean((wallet.activeVault?.funding || wallet.activeVault?.vaultIdHex) && (wallet.activeVault?.registered || wallet.activeVault?.vaultIdHex));

  const generateNewMnemonic = () => {
    const phrase = generateMnemonic(128);
    setMnemonic(phrase);
    setError('');
    setGeneratedInSession(true);
    setPhraseHidden(false);
    // 3-word verification challenge from the generated phrase itself.
    const wordsIn = phrase.split(' ');
    const positions = new Set<number>();
    while (positions.size < 3) positions.add(Math.floor(Math.random() * wordsIn.length));
    setChallenge([...positions].sort((a, b) => a - b).map(position => ({ position, answer: wordsIn[position] })));
    setChallengeInput(['', '', '']);
  };

  const copyMnemonic = async () => {
    if (!mnemonic) return;
    try {
      await navigator.clipboard.writeText(mnemonic.trim());
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      // ignore
    }
  };

  const create = async () => {
    setBusy(true);
    setError('');
    try {
      const [{ deriveIdentity }, { getQuorum }, { createVault }, { recoverVaultLifecycleState }] = await Promise.all([
        import('@ripcord/core/keys'),
        import('@ripcord/core/quorum'),
        import('@ripcord/core/vault'),
        import('@ripcord/core/lifecycle'),
      ]);
      const identity = deriveIdentity(mnemonic.trim(), network ?? 'regtest', index);
      const quorum = await getQuorum(wallet.daemonUrl, {
        allowInsecureHttp: wallet.daemonUrl.startsWith('http://127.0.0.1:') || wallet.daemonUrl.startsWith('http://localhost:'),
      });
      const derived = await createVault({
        network: network ?? 'regtest',
        nodePubkeys: quorum.nodePubkeys,
        csvBlocks: csv,
        userKeyDescriptor: identity.userKeyDescriptor,
        threshold: quorum.threshold,
      });
      const vault = await recoverVaultLifecycleState({
        vault: derived,
        bitcoinRpcBaseUrl: wallet.baseUrl,
        daemonBaseUrl: wallet.daemonUrl,
      });
      wallet.setIdentity(identity);
      await wallet.addVault(vault);
      onEnterWallet?.();
    } catch (e) {
      setError(composeFlowErrorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const completeFunding = async (explicitInput?: import('@ripcord/core/types').ExplicitSpendableInput) => {
    if (!wallet.identity || !wallet.activeVault) return;
    const activeVault = wallet.activeVault;
    // Snapshot before the long funding awaits (auto-lock can clear the live
    // identity mid-flow; this flow sits outside the tx queue and modals).
    const identityAtStart = wallet.identity;
    if (activeVault.vaultIdHex && (activeVault.registered || activeVault.funding)) {
      setFlow('complete');
      localStorage.removeItem(`ripcord:faucet:${identityAtStart.l1Address}`);
      clearSavedDepositTxid(activeVault);
      return;
    }
    setBusy(true);
    setError('');
    setFlow('depositing');
    try {
      const { fundVaultLifecycle } = await import('@ripcord/core/lifecycle');
      setFlow('depositing');
      const savedDeposit = readSavedDepositTxid(activeVault);
      const result = await fundVaultLifecycle({
        vault: activeVault,
        mnemonic: wallet.identity.mnemonic,
        bitcoinRpcBaseUrl: wallet.baseUrl,
        daemonBaseUrl: wallet.daemonUrl,
        amountSats: DEFAULT_VAULT_DEPOSIT_SATS,
        feeRateSatVb: 2,
        explicitInput,
        existingDepositTxid: savedDeposit ?? undefined,
        claimedOutpoints: wallet.claimedOutpointsFor(activeVault),
        onProgress: setFlow,
        onConfirmationPoll: setDepositConfirmations,
        onDepositBroadcast: deposit => {
          setDepositTxid(deposit.txid);
          setDepositConfirmations(0);
          writeSavedDepositTxid(activeVault, deposit.txid);
          void import('../lib/toasts').then(({ pushToast }) =>
            pushToast({
              title: 'Vault deposit broadcast',
              body: `${deposit.amountSats} sats into the vault. Track it on the explorer.`,
              href: explorerTxUrl(deposit.txid),
              hrefLabel: 'View transaction ↗',
              tone: 'success',
            }),
          );
        },
      });
      setFlow('complete');
      await wallet.updateVault({
        ...activeVault,
        funding: { txid: result.deposit.txid, vout: result.deposit.vout, valueSats: result.deposit.amountSats },
        vaultIdHex: result.vaultId,
        registered: true,
      });
      localStorage.removeItem(`ripcord:faucet:${identityAtStart.l1Address}`);
      clearSavedDepositTxid(activeVault);
    } catch (e) {
      const isSlow = isDaemonSlowError(e);
      setFlow(isSlow ? 'ready' : 'error');
      setError(composeFlowErrorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  // Auto-continue the funding pipeline the moment confirmed L1 funds sit at the
  // settlement address (user request 2026-10-15: "since we manually funded on
  // l1, step 1 to 3 should be automatically filled immediately funds land and
  // continue the process automatically"). One-shot ref guard; the pipeline's
  // persisted deposit-txid + claimed-outpoints adoption keep re-entry
  // idempotent, so no duplicate mints from auto-resume.
  const autoFundingStarted = useRef(false);
  useEffect(() => {
    if (autoFundingStarted.current) return;
    if (busy || vaultReady || flow === 'complete' || flow === 'depositing') return;
    if (!wallet.identity || !wallet.activeVault) return;
    if ((wallet.l1BalanceSats ?? 0n) <= 0n) return;
    autoFundingStarted.current = true;
    void completeFunding();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [busy, flow, vaultReady, wallet.l1BalanceSats, wallet.identity, wallet.activeVault]);

  useEffect(() => {
    if (!wallet.identity || !wallet.activeVault || busy || flow !== 'ready') return;
    if (wallet.activeVault.vaultIdHex && (wallet.activeVault.registered || wallet.activeVault.funding)) {
      localStorage.removeItem(`ripcord:faucet:${wallet.identity.l1Address}`);
      clearSavedDepositTxid(wallet.activeVault);
      setFlow('complete');
      return;
    }
    const savedFaucet = localStorage.getItem(`ripcord:faucet:${wallet.identity.l1Address}`);
    const savedDeposit = readSavedDepositTxid(wallet.activeVault);
    if (!savedFaucet && !savedDeposit) return;

    let mounted = true;
    const checkStatus = async () => {
      try {
        if (savedDeposit) {
          await completeFunding();
          return;
        }
        if (savedFaucet && /^[0-9a-f]{64}$/i.test(savedFaucet)) {
          const response = await fetch(bitcoinRpcUrl(), {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ jsonrpc: '2.0', id: Date.now(), method: 'getrawtransaction', params: [savedFaucet, true] }),
          });
          const payload = (await response.json()) as {
            result?: {
              confirmations?: number;
              vout: Array<{ n: number; value: number; scriptPubKey: { hex: string; address?: string } }>;
            };
          };
          if (!mounted) return;
          if (payload.result) {
            const targetAddr = wallet.identity?.l1Address;
            if (!targetAddr) return;
            const { addressToScriptPubKeyHex } = await import('@ripcord/core/deposit');
            const expectedScript = addressToScriptPubKeyHex(targetAddr, getActiveNetwork()).toLowerCase();
            const match = payload.result.vout?.find(
              v => v.scriptPubKey.hex.toLowerCase() === expectedScript || v.scriptPubKey.address === targetAddr
            );
            if (match) {
              await completeFunding({
                txid: savedFaucet,
                vout: match.n,
                amountSats: BigInt(Math.round(match.value * 1e8)),
                scriptPubKey: match.scriptPubKey.hex,
              });
            } else if ((payload.result.confirmations ?? 0) > 0) {
              await completeFunding();
            }
          }
        }
      } catch {
        // silent retry on next interval
      }
    };

    void checkStatus();
    const timer = setInterval(() => {
      void checkStatus();
    }, 10_000);

    return () => {
      mounted = false;
      clearInterval(timer);
    };
  }, [wallet.identity, wallet.vaults, busy, flow]);

  const isDepositBroadcast = Boolean(depositTxid || savedDepositTxid || wallet.activeVault?.funding);
  const isDepositConfirmed = ['minting', 'registering', 'complete'].includes(flow) || vaultReady;

  const statusText = vaultReady
    ? 'Your vault is funded and registered. You can now receive and send VTXOs.'
    : flow === 'depositing'
    ? 'Preparing and broadcasting your vault deposit…'
    : flow === 'confirming-deposit'
    ? `Your vault deposit is waiting for its block: ${depositConfirmations} of 1 confirmations so far.${getActiveNetwork() === 'signet' ? ' Signet blocks arrive irregularly; 20 to 30 minute gaps are normal. The deposit confirms in its own block.' : ` Mining takes ~5 to 10 min on ${networkLabel()}; the deposit and its faucet input confirm in the same block.`}`
    : flow === 'minting'
    ? 'Your deposit is confirmed. Creating your first spendable VTXO on Tachi.'
    : flow === 'registering'
    ? 'Your VTXO is ready. Registering the vault with live validators.'
    : flow === 'complete'
    ? 'Your wallet is funded, your first VTXO is created, and your vault is registered.'
    : isDepositBroadcast
    ? `Vault deposit broadcast (${truncate(depositTxid || savedDepositTxid || '', 10, 8)}). Monitoring Bitcoin L1 block mining in background (~10 min single wait).`
    : pendingFaucetTxid
    ? `Faucet funds broadcast (${truncate(pendingFaucetTxid, 10, 8)}). Chaining vault deposit without waiting for block mining…`
    : 'Fund this settlement address first, or continue if it already has confirmed L1 funds.';

  const fundingSteps = [
    { label: 'Faucet funds broadcast', done: Boolean(pendingFaucetTxid) || isDepositBroadcast || flow !== 'ready' || vaultReady },
    { label: 'Vault deposit broadcast', done: isDepositBroadcast || ['confirming-deposit', 'minting', 'registering', 'complete'].includes(flow) || vaultReady },
    { label: getActiveNetwork() === 'signet' ? 'Faucet confirmed on L1' : 'Faucet confirmed on L1 (same block as the deposit)', done: isDepositConfirmed },
    { label: 'Deposit confirmed on L1', done: isDepositConfirmed },
    { label: 'Spendable VTXO minted', done: ['registering', 'complete'].includes(flow) || vaultReady },
    { label: 'Vault registered', done: flow === 'complete' || vaultReady },
  ];

  const words = mnemonic.trim().split(/\s+/).filter(Boolean);

  if (!network) return <NetworkSelect onChoose={(n) => { wallet.setNetwork(n); setNetwork(n); }} />;

  // One screen per step (2026-11-29 fit fix): the old form stacked
  // the progress card, heading, textarea, chip grid, challenge, vault
  // card, advanced fields and button into one 2,400px scroll. Each step
  // below is its own screen with the slim setup strip on top. The
  // "Vault created" row Johnson screenshotted was the old tall progress
  // card, scrolled so only its last row showed; it is gone, the strip
  // carries the same four steps without the card.
  const backupConfirmed =
    challengePassed || (words.length === 12 && challenge.length === 0);
  const setupDone = wallet.identity ? 4 : backupConfirmed ? 3 : 1;
  const derivedStep = !words.length ? 'write' : !backupConfirmed ? 'confirm' : 'vault';
  const view = stepView === 'challenge' && backupConfirmed ? 'vault' : stepView ?? derivedStep;
  const fundingActive = Boolean(busy || pendingFaucetTxid || isDepositBroadcast || flow !== 'ready');

  const faucetModal = faucet && wallet.identity ? (
    <FaucetModal
      address={wallet.identity.l1Address}
      onClose={() => setFaucet(false)}
      onConfirmed={(_txid, explicitInput) => {
        setFaucet(false);
        void import('../lib/toasts').then(({ pushToast }) =>
          pushToast({
            title: 'Faucet funds broadcast',
            body: 'Test funds are on their way to your wallet.',
            href: explorerTxUrl(_txid),
            hrefLabel: 'View transaction ↗',
            tone: 'success',
          }),
        );
        void completeFunding(explicitInput);
      }}
    />
  ) : null;

  // ---- Identity exists: funding. Two screens, not one long stack:
  // the ready card with its actions, and the funding progress on its
  // own screen while a deposit is running. ----
  if (wallet.identity) {
    if (fundingActive) {
      return <section className="flow-screen create-wallet-screen">
        <div className="flow-heading">
          <p className="eyebrow">Fund your vault</p>
          <h2>Funding in progress</h2>
          <p>{statusText}</p>
        </div>
        <ol className="funding-progress" aria-label="Vault funding progress">
          {fundingSteps.map((step, position) => {
            const active = !step.done && fundingSteps.slice(0, position).every(item => item.done);
            return (
              <li key={step.label} className={step.done ? 'passed' : active ? 'active' : 'pending'}>
                <span aria-hidden="true">{step.done ? '✓' : position + 1}</span>
                {step.label}
              </li>
            );
          })}
        </ol>
        <p className={flow === 'error' && !isDaemonSlowError(error) ? 'inline-error' : 'flow-note'} role={flow === 'error' && !isDaemonSlowError(error) ? 'alert' : 'status'}>
          {error || statusText}
        </p>
        {(depositTxid || savedDepositTxid) && (
          <L1Txid txid={(depositTxid || savedDepositTxid)!} className="explorer-link">
            Copy deposit txid
          </L1Txid>
        )}
        {pendingFaucetTxid && flow === 'ready' && (
          <L1Txid txid={pendingFaucetTxid} className="explorer-link">
            Copy faucet txid
          </L1Txid>
        )}
        {(vaultReady || flow === 'complete') && onEnterWallet && (
          <div className="rc-stepnav">
            <button type="button" className="rc-btn-primary" onClick={onEnterWallet}>
              Enter wallet →
            </button>
          </div>
        )}
        {faucetModal}
      </section>;
    }
    return <section className="flow-screen create-wallet-screen">
      <div className="flow-heading">
        <p className="eyebrow">Create wallet</p>
        <h2>Fund &amp; Register TAURUS Vault</h2>
        <p>Fund your L1 settlement address to mint your first VTXO and register with consensus validators.</p>
      </div>
      <div className="flow-success">
        <strong>{vaultReady || flow === 'complete' ? 'Vault ready' : busy ? 'Funding in progress' : 'Identity ready'}</strong>
        <dl>
          <div><dt>Receive</dt><dd>{truncate(wallet.identity.userAddress, 14, 10)}</dd></div>
          <div><dt>L1 settlement</dt><dd>{truncate(wallet.identity.l1Address, 14, 10)}</dd></div>
          <div><dt>Path</dt><dd>{wallet.identity.userKeyDescriptor.path}</dd></div>
          {depositTxid && <div><dt>Deposit tx</dt><dd>{truncate(depositTxid, 14, 10)}</dd></div>}
        </dl>
        {!vaultReady && flow !== 'complete' && (
          <div className="flow-actions">
            <button className="test-pull" disabled={busy} onClick={() => setFaucet(true)}>
              {pendingFaucetTxid ? 'Check funding status' : 'Request test funds'}
            </button>
            <button className="secondary-action" disabled={busy} onClick={() => void completeFunding()}>
              I already have confirmed funds
            </button>
            {onEnterWallet && (
              <button
                type="button"
                className="secondary-action"
                style={{ border: 0, background: 'transparent', textDecoration: 'underline', cursor: 'pointer', padding: '0 12px' }}
                onClick={onEnterWallet}
              >
                Skip to wallet →
              </button>
            )}
          </div>
        )}
        {(vaultReady || flow === 'complete') && onEnterWallet && (
          <div className="flow-actions" style={{ marginTop: '16px' }}>
            <button type="button" className="test-pull" onClick={onEnterWallet}>
              Enter wallet →
            </button>
          </div>
        )}
        <p className={flow === 'error' && !isDaemonSlowError(error) ? 'inline-error' : 'flow-note'} role={flow === 'error' && !isDaemonSlowError(error) ? 'alert' : 'status'}>
          {error || statusText}
        </p>
        {pendingFaucetTxid && flow === 'ready' && (
          <L1Txid txid={pendingFaucetTxid} className="explorer-link">
            Copy faucet txid
          </L1Txid>
        )}
        {(depositTxid || savedDepositTxid) && (
          <L1Txid txid={(depositTxid || savedDepositTxid)!} className="explorer-link">
            Copy deposit txid
          </L1Txid>
        )}
      </div>
      {faucetModal}
    </section>;
  }

  // ---- Step 2: write the phrase down. Textarea, Generate, Continue.
  // No chip grid, no challenge, no vault card, no advanced fields here. ----
  if (view === 'write') {
    return <section className="flow-screen create-wallet-screen">
      <SetupProgressStrip step={2} done={1} />
      <div className="flow-heading">
        <p className="eyebrow">Create wallet</p>
        <h2>Create a wallet</h2>
        <p>Step 2 of 4. Write these 12 words down on paper, in order. They are the only way back in, and Ripcord never stores them.</p>
      </div>
      <form onSubmit={e => { e.preventDefault(); setStepView(null); }}>
        <label>12-word BIP-39 mnemonic
          <textarea
            value={mnemonic}
            onChange={e => {
              setMnemonic(e.target.value);
              // A hand-entered phrase proves possession; no challenge needed.
              if (generatedInSession) {
                setGeneratedInSession(false);
                setChallenge([]);
              }
              setStepView(null);
            }}
            autoComplete="off"
            spellCheck={false}
            required
            rows={3}
          />
          <div className="mnemonic-actions">
            <button type="button" className="secondary-action" onClick={() => { generateNewMnemonic(); setStepView(null); }}>
              Generate a new recovery phrase
            </button>
            {words.length === 12 && (
              <button type="button" className="secondary-action" onClick={() => void copyMnemonic()}>
                {copied ? 'Copied to clipboard' : 'Copy phrase'}
              </button>
            )}
          </div>
          <small className="form-help">Write it down and keep it offline. Anyone with this phrase can control the wallet.</small>
        </label>
        <div className="rc-stepnav">
          <button className="test-pull" type="submit" disabled={words.length !== 12}>
            Continue to confirm backup
          </button>
          {onBackToIntro && (
            <button type="button" className="link-action setup-back-link" onClick={() => { onBackToIntro(); scrollPhoneToTop(); }}>
              ← Back
            </button>
          )}
        </div>
      </form>
      {onRecover && (
        <p className="setup-fresh" style={{ textAlign: 'center' }}>
          Already have a phrase?{' '}
          <button type="button" className="link-action" onClick={onRecover}>Recover wallet →</button>
        </p>
      )}
    </section>;
  }

  // ---- Step 3a: check your words. Chip grid only. ----
  if (view === 'confirm') {
    return <section className="flow-screen create-wallet-screen">
      <SetupProgressStrip step={3} done={1} />
      <div className="flow-heading">
        <p className="eyebrow">Create wallet</p>
        <h2>Create a wallet</h2>
        <p>Step 3 of 4. Check your words. Read them back, then confirm the backup on the next screen.</p>
      </div>
      <form onSubmit={e => { e.preventDefault(); setStepView('challenge'); scrollPhoneToTop(); }}>
        {words.length === 12 && (
          <>
            <div className="mnemonic-reveal-row">
              <span className="address-label">Recovery phrase words</span>
              <button type="button" className="secondary-action-compact" onClick={() => setPhraseHidden(hidden => !hidden)}>
                {phraseHidden ? 'Reveal words' : 'Hide words'}
              </button>
            </div>
            <div className="mnemonic-chip-grid" aria-label="Recovery phrase words">
              {words.map((word, i) => (
                <div key={i} className="mnemonic-chip">
                  <span className="chip-idx">{String(i + 1).padStart(2, '0')}</span>
                  <span className={`chip-word ${phraseHidden ? 'chip-word-hidden' : ''}`}>
                    {phraseHidden ? '••••••' : word}
                  </span>
                </div>
              ))}
            </div>
          </>
        )}
        <div className="rc-stepnav">
          <button className="test-pull" type="submit">
            Continue to the backup check
          </button>
          <button type="button" className="link-action setup-back-link" onClick={() => { setStepView('write'); scrollPhoneToTop(); }}>
            ← Back to the phrase
          </button>
        </div>
      </form>
    </section>;
  }

  // ---- Step 3b: confirm the backup. The 3-word challenge only. ----
  if (view === 'challenge') {
    return <section className="flow-screen create-wallet-screen">
      <SetupProgressStrip step={3} done={1} />
      <div className="flow-heading">
        <p className="eyebrow">Create wallet</p>
        <h2>Create a wallet</h2>
        <p>Step 3 of 4. Confirm the backup: fill in the missing words to prove you wrote the phrase down.</p>
      </div>
      <form onSubmit={e => { e.preventDefault(); void create(); }}>
        {challenge.length > 0 && (
          <div className="backup-challenge" aria-label="Backup verification">
            <p className="address-label">Backup check: confirm you wrote the phrase down</p>
            <small className="form-help">
              Fill in the missing words. This wallet cannot recover a lost phrase, so we verify the backup before funding.
            </small>
            <div className="backup-challenge-fields">
              {challenge.map((entry, i) => (
                <label key={entry.position} className="backup-challenge-field">
                  <span>Word #{entry.position + 1}</span>
                  <input
                    type="text"
                    autoComplete="off"
                    spellCheck={false}
                    value={challengeInput[i]}
                    onChange={event => {
                      const next = [...challengeInput];
                      next[i] = event.target.value;
                      setChallengeInput(next);
                    }}
                    aria-label={`Word number ${entry.position + 1}`}
                  />
                </label>
              ))}
            </div>
            {challengePassed && <p className="flow-note" role="status">Backup verified. All three words match.</p>}
          </div>
        )}
        <div className="rc-stepnav">
          <button className="test-pull" disabled={busy || (challenge.length > 0 && !challengePassed)}>
            {busy
              ? 'Deriving and reading quorum…'
              : challenge.length > 0 && !challengePassed
                ? 'Verify the backup check above to continue'
                : 'Create identity and vault'}
          </button>
          <button type="button" className="link-action setup-back-link" onClick={() => { setStepView('confirm'); scrollPhoneToTop(); }}>
            ← Back to your words
          </button>
        </div>
        {error && (
          <div className="error-with-retry">
            <p className="inline-error" role="alert">{error}</p>
            <button type="button" className="secondary-action-compact" onClick={() => void create()}>
              Retry
            </button>
          </div>
        )}
      </form>
    </section>;
  }

  // ---- Step 4: the vault. Vault card and the Create button only;
  // advanced settings live on their own screen behind a link. ----
  if (showAdvanced) {
    return <section className="flow-screen create-wallet-screen">
      <SetupProgressStrip step={4} done={3} />
      <div className="flow-heading">
        <p className="eyebrow">Create wallet</p>
        <h2>Advanced settings</h2>
        <p>Only change these if you know what they do. The defaults work for every normal vault.</p>
      </div>
      <label className="advanced-field"><span>Vault key index (advanced)</span><input type="number" min="0" step="1" inputMode="numeric" value={index} onChange={event => setIndex(Math.max(0, Math.floor(Number(event.target.value) || 0)))} /></label>
      <label className="advanced-field">
        <span>CSV timelock in blocks (advanced)</span>
        <input type="number" min="1" step="1" inputMode="numeric" value={csv} onChange={event => setCsv(Math.max(1, Math.floor(Number(event.target.value) || 2)))} />
      </label>
      <small className="form-help">The CSV timelock sets how many blocks your unilateral exit must mature. Leave at 2 unless you know you need otherwise.</small>
      <div className="rc-stepnav">
        <button type="button" className="rc-btn-secondary" onClick={() => { setShowAdvanced(false); scrollPhoneToTop(); }}>
          ← Back to the vault
        </button>
      </div>
    </section>;
  }

  return <section className="flow-screen create-wallet-screen">
    <SetupProgressStrip step={4} done={3} />
    <div className="flow-heading">
      <p className="eyebrow">Create wallet</p>
      <h2>Create a wallet</h2>
      <p>Step 4 of 4. Backup confirmed. Create the vault to finish setup.</p>
    </div>
    <form onSubmit={e => { e.preventDefault(); void create(); }}>
      <div className="rc-card" aria-label="Your vault">
        <div className="rc-card-head"><h3>Your vault</h3></div>
        <dl className="rc-kv rc-kv-rows">
          <div><dt>Policy</dt><dd>5 of 7 signers, Taproot</dd></div>
          <div><dt>Receive keys</dt><dd>BIP-84</dd></div>
          <div><dt>Signing</dt><dd>BIP-340 Schnorr</dd></div>
          <div><dt>Network</dt><dd>{networkLabel()}</dd></div>
        </dl>
      </div>
      <div className="rc-stepnav">
        <button className="test-pull" disabled={busy}>
          {busy ? 'Deriving and reading quorum…' : 'Create identity and vault'}
        </button>
        <div className="rc-stepnav-links">
          <button type="button" className="link-action setup-back-link" onClick={() => { setShowAdvanced(true); scrollPhoneToTop(); }}>
            Advanced settings →
          </button>
          <button type="button" className="link-action setup-back-link" onClick={() => { setStepView(challenge.length > 0 ? 'confirm' : 'write'); scrollPhoneToTop(); }}>
            ← Back to your words
          </button>
        </div>
      </div>
      {error && (
        <div className="error-with-retry">
          <p className="inline-error" role="alert">{error}</p>
          <button type="button" className="secondary-action-compact" onClick={() => void create()}>
            Retry
          </button>
        </div>
      )}
    </form>
  </section>;

}
