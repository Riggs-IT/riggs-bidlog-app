import {useCallback, useEffect, useRef, useState} from 'react';
import {readAttention, readDocuments, contractDownloadHref} from './contractDocuments.mjs';
import {PdfFile} from '../PdfFiles.jsx';

export function useContractAttention(user) {
  const [state, setState] = useState({items:[], loading:false, error:''});
  const request = useRef(null);
  const enabled = user?.contractDocumentsEnabled === true;
  const eid = user?.eid;
  const refresh = useCallback(async () => {
    request.current?.abort();
    setState({items:[], loading:enabled, error:''});
    if (!enabled) return;
    const ctrl = new AbortController();
    request.current = ctrl;
    try {
      const items = await readAttention(ctrl.signal);
      if (!ctrl.signal.aborted) setState({items, loading:false, error:''});
    } catch {
      if (!ctrl.signal.aborted) setState({items:[], loading:false, error:'Supplier contract reviews could not be checked.'});
    }
  }, [enabled, eid]);
  useEffect(() => { void refresh(); return () => request.current?.abort(); }, [refresh]);
  return {...state, enabled, refresh};
}

export default function ContractDocuments({row, onReload, busy}) {
  const [state, setState] = useState({data:null, message:'', stale:false});
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    const ctrl = new AbortController();
    setState({data:null, message:'', stale:false});
    readDocuments(row, ctrl.signal).then(data => {
      if (!ctrl.signal.aborted) setState({data, message:'', stale:false});
    }).catch(err => {
      if (!ctrl.signal.aborted) setState({data:null, stale:err.status===409,
        message:err.status===409 ? 'The document history could not be verified for this revision.' :
          'Verified supplier documents are unavailable.'});
    });
    return () => ctrl.abort();
  }, [row, retry]);
  const {data} = state;
  return <section className="contract-documents" aria-label="Verified supplier documents">
    <h3>Verified supplier documents</h3>
    {state.message ? <div role="status"><p>{state.message}</p>
      <button type="button" className="secondary-button" disabled={busy}
        onClick={state.stale ? onReload : ()=>setRetry(n=>n+1)}>{state.stale ? 'Reload contract' : 'Retry documents'}</button></div>
    : !data ? <p role="status">Checking document receipts…</p>
    : <><p className="muted">{data.lastReviewedRevision===null ? 'Awaiting the first Accounting review.' :
      `Last Accounting review at revision ${data.lastReviewedRevision}. ${data.documents.filter(d=>d.addedSinceReview).length} added since then.`}</p>
      <p className="muted">Open the verified PDF to review or download the original.</p>
      <ul>{data.documents.map((doc,i)=><li key={i}>
        <PdfFile name={doc.name} downloadHref={contractDownloadHref(row,doc)} description={`${doc.sizeBytes.toLocaleString()} bytes · Verified receipt`}/>
        {doc.addedSinceReview && data.lastReviewedRevision!==null && <span className="contract-document-new">Added since review</span>}
        <details><summary>SHA-256 fingerprint</summary><code>{doc.sha256}</code></details>
      </li>)}</ul></>}
  </section>;
}
