import { useState } from 'react';

/**
 * P0 UX 2026-11-30: Docs used to eject the user from the wallet the
 * moment the screen opened (a useEffect window.location.replace to
 * /docs, or to the GitHub README on a signet host). The mockup shows
 * six guide rows, each a full page inside Docs. The guides live here
 * now, in plain words for vault owners, not protocol engineers. The
 * only way out is a labelled link inside a guide, to the full docs.
 */
const GUIDES: Array<{ id: string; title: string; sub: string; body: string[] }> = [
  {
    id: 'vault-spends',
    title: 'How a 5-of-7 vault spends',
    sub: 'Thresholds, signers and Taproot, plainly',
    body: [
      'Your vault is a Taproot address guarded by 7 signers. Any 5 of them together can approve a spend. No single signer, and no single device, can move your money alone.',
      'Your key is one of the 7. The other 6 are the Tachi validators. When you send, your key signs and the quorum co-signs, so the spend is a 5-of-7 threshold signature, not one person\'s say-so.',
      'The vault address itself is derived from your recovery phrase, so the same phrase always rebuilds the same vault. Lose the phrase and nobody, not Ripcord and not the validators, can rebuild it for you.',
      'Normal sends are cooperative and instant off-chain. If cooperation ever fails, the unilateral exit is still yours, see "Exiting on your own".',
    ],
  },
  {
    id: 'exit',
    title: 'Exiting on your own',
    sub: 'CSV timelocks, the certificate and the dry run',
    body: [
      'Exit means leaving the vault system entirely: your funds go back to your own Bitcoin L1 settlement address, on-chain, with no validator and no permission needed.',
      'The way out is a Tapscript leaf in the vault with a CSV timelock, a number of blocks that must pass after the vault is funded before the exit can be spent. The Exit Readiness Certificate checks four things before you ever need it: the timelock, that your key controls the exit leaf, the script shape, and the tree proof.',
      'Before you exit, run the dry run. It builds the exact exit transaction, shows where the funds go, the fee, and the size, and signs nothing. If the dry run cannot build, the exit cannot run, and you find out before any money moves.',
      'Once the exit confirms, the vault is spent and its off-chain notes are void. Their value is already in your L1 total, so there is nothing left to recover from the notes themselves.',
    ],
  },
  {
    id: 'proofs',
    title: 'Reading HAT and RIP proofs',
    sub: 'What each proof attests, and its limits',
    body: [
      'Every off-chain transfer carries two proofs. HAT, the Holding Attestation, proves the sender held the note they spent. RIP, the Receipt Inclusion Proof, proves the transfer was included in a Tachi epoch.',
      'A HAT is linked into its RIP, so a receipt that verifies is a transfer whose sender provably held the funds and whose inclusion is provably recorded. Verify a pair again any time from the Proofs screen.',
      'The honest limit: proofs are attested by the Tachi daemon, not recomputed on your device from first principles. A verified proof means the daemon\'s attestation checks out against the epoch data, not that you independently re-ran the whole chain.',
      'Minted notes, the first VTXO from a deposit, have no HAT or RIP, because nothing was transferred. Their proof is the L1 deposit itself, visible on the Vault screen.',
    ],
  },
  {
    id: 'vtxo-expiry',
    title: 'VTXO expiry and rotation',
    sub: 'Why notes end, and what to do in time',
    body: [
      'A VTXO is an off-chain note backed by one L1 funding outpoint. The note is good exactly while its backing is unspent on L1. Ripcord does not put a calendar expiry date on notes, so there is no countdown to watch.',
      'A note ends in two ways. It is spent when you send it, and it becomes void when its backing is spent, which is what happens when the vault exits to L1. A void note stays visible as history, labelled Void, and is never spendable again.',
      'Rotation is how you get fresh notes: fund a new deposit round from your L1 funds and a new note is minted, backed by the new funding outpoint. Old spent and void notes stay in the list as history.',
      'If a note ever shows as unbacked, meaning its sats exceed the verified L1 reserves, it is excluded from your spendable balance and labelled, never hidden and never counted as money you can send.',
    ],
  },
  {
    id: 'recovery',
    title: 'Recovering after a wipe',
    sub: 'Mnemonic recovery, step by step',
    body: [
      'Everything about your vault can be rebuilt from its 12-word recovery phrase, after a full browser wipe, on a new device, anywhere. Nothing about the vault lives only in this app.',
      'Open Recover wallet, pick the same network the vault was created on, and enter the 12 words in order. The app derives your keys, asks the live quorum, scans the chain for vaults matching the phrase, and checks each one against its funding script on L1.',
      'Picking the wrong network is the most common failure: a vault created on Signet will not be found on Regtest, and the other way round. If recovery finds nothing, try the other network before assuming the phrase is wrong.',
      'Your phrase is checked locally against the BIP-39 wordlist and checksum. It is never sent anywhere, never stored, and cleared after a successful recovery.',
    ],
  },
  {
    id: 'limits',
    title: 'Known limits',
    sub: 'No mainnet yet, daemon-attested proofs, no epoch settlement',
    body: [
      'Ripcord runs on Tachi regtest and Tachi signet only. It is not on Bitcoin mainnet and it is not production custody. All funds in it are test funds.',
      'Proofs are attested by the Tachi daemon. Verification checks the daemon\'s attestation against epoch data, it does not independently re-derive the chain on your device.',
      'Off-chain transfers settle instantly between wallets, but they do not settle on Bitcoin L1 until an exit. The L1 settlement address is where funds land when you exit, and where deposits start.',
      'The faucet is rate-limited: regtest claims are anonymous, signet claims need sign-in on the faucet site and are capped per account per day. The app can never promise faucet funds, only request them.',
    ],
  },
];

export function DocsScreen() {
  const [selected, setSelected] = useState<string | null>(null);
  const guide = GUIDES.find(g => g.id === selected);

  if (guide) {
    return (
      <div>
        <div className="rc-stepnav" style={{ marginBottom: '12px' }}>
          <button type="button" className="link-action setup-back-link" onClick={() => setSelected(null)}>
            ← Back to docs
          </button>
        </div>
        <div className="flow-heading">
          <p className="eyebrow">Docs</p>
          <h2>{guide.title}</h2>
          <p>{guide.sub}</p>
        </div>
        <div className="rc-card">
          {guide.body.map((paragraph, i) => (
            <p key={i} className="rc-card-sub" style={{ marginBottom: i === guide.body.length - 1 ? 0 : 12 }}>
              {paragraph}
            </p>
          ))}
        </div>
        <p className="form-help" style={{ marginTop: '12px' }}>
          Want the full technical docs?{' '}
          <a href="https://github.com/Jayanng/ripcord#readme" target="_blank" rel="noreferrer">
            Open the full docs on GitHub ↗ (external link, leaves the wallet)
          </a>
        </p>
      </div>
    );
  }

  return (
    <div>
      <p className="rc-card-sub" style={{ marginBottom: '12px' }}>
        Short guides, written for vault owners, not protocol engineers.
      </p>
      <div className="rc-card" style={{ padding: '4px 16px' }}>
        {GUIDES.map((item, i) => (
          <button key={item.id} type="button" className="rc-linkrow" onClick={() => setSelected(item.id)}>
            <span>
              <strong style={{ display: 'block' }}>{i + 1}. {item.title}</strong>
              <small style={{ color: 'var(--text-2)', fontSize: '12.5px' }}>{item.sub}</small>
            </span>
            <span aria-hidden="true">→</span>
          </button>
        ))}
      </div>
      <p className="form-help" style={{ marginTop: '12px' }}>
        In the mockup the guides open as summaries. Here each one is a full page inside Docs.
      </p>
    </div>
  );
}
