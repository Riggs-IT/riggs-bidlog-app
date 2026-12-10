import {useEffect, useRef, useState} from 'react';
import {savedReview, sendContractChange} from './contractReview.mjs';
import {clientEditRequest, clientDates, clientStatuses, validClientRequest} from './clientContractEdit.mjs';

export default function ClientContractEdit({row, actorEid, onActivity, onSaved, onReload}) {
  const key = `riggs.clientContractEdit.${actorEid}.${row.contractId}`;
  const [stored] = useState(() => {
    try { return {body:savedReview(window.sessionStorage,key,validClientRequest)}; }
    catch { return {error:'The pending client edit could not be read. Open the contract in a new tab to check its revision.'}; }
  });
  const [pending, setPending] = useState(stored.body);
  const [open, setOpen] = useState(Boolean(stored.body || stored.error));
  const [edits, setEdits] = useState(stored.body?.changes ?? {});
  const [message, setMessage] = useState(stored.error || (pending ? 'A previous save is awaiting confirmation.' : ''));
  const [phase, setPhase] = useState(stored.error ? 'blocked' : 'ready');
  const busy = useRef(false);
  const saving = phase === 'saving';
  const dirty = !pending && phase === 'ready' && Object.keys(edits).length > 0;
  useEffect(() => {
    onActivity?.({dirty,busy:saving});
    return () => onActivity?.({dirty:false,busy:false});
  }, [dirty,saving,onActivity]);

  function value(key) {
    return (Object.hasOwn(edits,key) ? edits[key] : row[key]) ?? '';
  }

  function change(key, value) {
    setMessage('');
    setEdits(current => {
      const next = {...current};
      if ((row[key] ?? '') === value) delete next[key];
      else next[key] = value;
      return next;
    });
  }

  async function submit(event) {
    event.preventDefault();
    if (busy.current || phase !== 'ready') return;
    busy.current = true;
    let body = pending;
    try {
      if (!body) {
        body = clientEditRequest(row,edits,crypto.randomUUID());
        window.sessionStorage.setItem(key,JSON.stringify(body));
        setPending(body);
      }
    } catch (error) {
      setMessage(error.name === 'Error' ? error.message : 'This tab could not store the request. Check browser storage and retry.');
      busy.current = false;
      return;
    }
    setPhase('saving');
    setMessage('');
    try {
      const receipt = await sendContractChange(row.contractId,'client-edit',body);
      window.sessionStorage.removeItem(key);
      onSaved(receipt);
    } catch (error) {
      if ([404,409,422].includes(error.status)) {
        window.sessionStorage.removeItem(key);
        setPending(null);
        setPhase('reload');
        setMessage('Reload to check the current contract revision and values before making another edit.');
      } else if ([401,403].includes(error.status)) {
        setPhase('reload');
        setMessage('Edit access is unavailable. Reload after signing in or checking your Accounting access.');
      } else {
        setPhase('ready');
        setMessage('The save result is unknown. Retry the same request to confirm it.');
      }
    } finally { busy.current = false; }
  }

  if (!open) return <button type="button" className="secondary-button" onClick={()=>setOpen(true)}>Edit client contract</button>;
  return <form className="contract-review" onSubmit={submit}>
    <h3>Edit client contract</h3>
    <fieldset disabled={Boolean(pending) || phase !== 'ready'}>
      <label>Contract status<select value={value('contractStatus')} onChange={e=>change('contractStatus',e.target.value)}>
        {clientStatuses.map(status=><option key={status}>{status}</option>)}
      </select></label>
      <label>Agreed contract amount<input inputMode="decimal" value={value('contractAmount')} onChange={e=>change('contractAmount',e.target.value)} /></label>
      <label>Retention (as stated in agreement)<input maxLength={100} value={value('retention')} onChange={e=>change('retention',e.target.value)} /></label>
      {clientDates.map(([key,label])=><label key={key}>{label}<input type="date" value={value(key)} onChange={e=>change(key,e.target.value)} /></label>)}
    </fieldset>
    <p className="muted">Clear a recorded amount, retention or date by leaving that field blank.</p>
    {message && <p role="status">{message}</p>}
    {phase === 'reload' ? <button type="button" className="secondary-button" onClick={onReload}>Reload contract</button>
      : <button type="submit" className="primary-button" disabled={phase !== 'ready' || (!dirty && !pending)}>
        {saving ? 'Saving…' : pending ? 'Retry same save' : 'Save changes'}
      </button>}
    {!pending && phase === 'ready' &&
      <button type="button" className="secondary-button" onClick={()=>{
        if (dirty && !window.confirm('Discard unsaved Accounting contract changes?')) return;
        setEdits({});setMessage('');setOpen(false);
      }}>Cancel</button>}
  </form>;
}
