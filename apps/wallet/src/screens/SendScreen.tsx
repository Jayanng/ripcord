import { SendForm } from '../components/SendForm';

export function SendScreen({ onBack }: { onBack?: () => void }) {
  return (
    <section className="flow-screen send-screen">
      {onBack && (
        <button
        type="button"
        className="rc-back"
        onClick={onBack}
        aria-label="Back to wallet"
      >
        ←
      </button>
      )}
      <div className="rc-screen-head">
        <h2>Send VTXO sats</h2>
        <p>Inputs are selected from the live daemon. Change returns to your own user key, never the vault address.</p>
      </div>
      <SendForm />
    </section>
  );
}

