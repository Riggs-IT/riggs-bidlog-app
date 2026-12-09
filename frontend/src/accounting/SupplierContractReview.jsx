import {useEffect, useRef, useState} from 'react';
import {reviewRequest, savedReview, sendReview, supplierStatuses} from './contractReview.mjs';

export default function SupplierContractReview({row, actorEid, onSaved, onReload, onActivity}) {
  const key = `riggs.contractReview.${actorEid}.${row.contractId}`;
  const [stored] = useState(() => {
    try { return {body: savedReview(window.sessionStorage, key)}; }
    catch { return {error: 'The pending review could not be read. Reopen this contract in a new tab and check its current revision.'}; }
  });
  const [pending, setPending] = useState(stored.body);
  const [status, setStatus] = useState(stored.body?.contractStatus ?? row.contractStatus);
  const [amount, setAmount] = useState(stored.body && Object.hasOwn(stored.body, 'contractAmount')
    ? stored.body.contractAmount ?? '' : row.contractAmount ?? '');
  const [phase, setPhase] = useState(stored.error ? 'blocked' : 'ready');
  const [message, setMessage] = useState(stored.error || (stored.body ? 'A previous submission is awaiting confirmation.' : ''));
  const busy = useRef(false);
  const dirty = phase === 'ready' && !pending &&
    (status !== row.contractStatus || amount !== (row.contractAmount ?? ''));
  const saving = phase === 'saving';
  useEffect(() => {
    onActivity?.({dirty, busy:saving});
    return () => onActivity?.({dirty:false, busy:false});
  }, [dirty, saving, onActivity]);

  async function submit(event) {
    event.preventDefault();
    if (busy.current || phase !== 'ready') return;
    busy.current = true;
    let body = pending;
    try {
      if (!body) {
        body = reviewRequest(row, status, amount, crypto.randomUUID());
        window.sessionStorage.setItem(key, JSON.stringify(body));
        setPending(body);
      }
    } catch (err) {
      setMessage(err?.name === 'Error' ? err.message : 'Review request could not be saved in this tab.');
      busy.current = false;
      return;
    }
    setPhase('saving');
    setMessage('');
    try {
      const receipt = await sendReview(row.contractId, body);
      window.sessionStorage.removeItem(key);
      onSaved(receipt);
    } catch (err) {
      if ([401, 403, 404, 409, 422].includes(err.status)) {
        window.sessionStorage.removeItem(key);
        setPending(null);
        setPhase('reload');
        setMessage(err.status === 409 ? 'The contract revision or its ownership changed. Reload and review the current values.'
          : [401,403].includes(err.status) ? 'Review access is unavailable. Reload to check your access.'
          : 'The review could not be applied. Reload the contract and check its values.');
      } else {
        setPhase('ready');
        setMessage('The review result is unknown. Retry the same request to check it.');
      }
    } finally { busy.current = false; }
  }

  return <form className="contract-review" onSubmit={submit}>
    <h3>Accounting review</h3>
    <fieldset disabled={Boolean(pending) || phase !== 'ready'}>
      <label>Contract status<select value={status} onChange={e=>setStatus(e.target.value)}>
        {supplierStatuses.map(s=><option key={s}>{s}</option>)}
      </select></label>
      <label>Agreed contract amount<input inputMode="decimal" value={amount} onChange={e=>setAmount(e.target.value)}
        aria-describedby="contract-amount-hint" /></label>
    </fieldset>
    <p id="contract-amount-hint" className="muted">Leave the amount blank to clear it. The JIS supplier amount stays separate.</p>
    {message && <p role="status">{message}</p>}
    {phase === 'reload' ? <button type="button" className="secondary-button" onClick={onReload}>Reload contract</button>
      : <button type="submit" className="primary-button" disabled={phase !== 'ready'}>
        {phase === 'saving' ? 'Saving review…' : pending ? 'Retry same review' : 'Confirm review'}
      </button>}
  </form>;
}
