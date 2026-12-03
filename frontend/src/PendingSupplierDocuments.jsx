import {useEffect,useRef,useState} from 'react';
import {SUPPLIER_CATEGORIES,MAX_SUPPLIER_PDF,listDocuments,uploadDocument,downloadPath,supplierName} from './supplierDocuments.mjs';
import {createSetupOperationId} from './projectSetupAuthoring.mjs';

// One shared load and upload lane for all seven cells; no automatic POST replay.
export function useSupplierDocuments(setupId,capability,cycle,onBusyChange){
  const available=capability?.available===true;
  const [rows,setRows]=useState(null),[error,setError]=useState(null),[loading,setLoading]=useState(false),[uploading,setUploading]=useState(false),[attempt,setAttempt]=useState(null),[reload,setReload]=useState(0);
  const inFlight=useRef(false);
  useEffect(()=>{
    if(!available){setRows(null);setError(null);return;}
    const abort=new AbortController();setLoading(true);setRows(null);setError(null);
    listDocuments(setupId,{signal:abort.signal}).then(r=>{if(!abort.signal.aborted)setRows(r);}).catch(()=>{if(!abort.signal.aborted)setError('Unable to read verified document receipts.');}).finally(()=>{if(!abort.signal.aborted)setLoading(false);});
    return ()=>abort.abort();
  },[setupId,available,cycle,reload]);
  async function upload(category,file){
    if(inFlight.current||!available||capability.canUpload!==true||loading||!rows||rows.some(r=>r.state!=='VERIFIED')||attempt)return false;
    let op;
    try{supplierName(file.name);if(!file.size||file.size>MAX_SUPPLIER_PDF||!SUPPLIER_CATEGORIES.has(category))throw Error('Choose a PDF up to 20 MiB.');op=createSetupOperationId();}catch(e){setError(e.message);return false;}
    inFlight.current=true;setUploading(true);onBusyChange?.(true);setError(null);
    try{
      const receipt=await uploadDocument(setupId,category,file,{op});
      setRows(old=>[receipt,...(old||[]).filter(r=>r.operationId!==receipt.operationId)]);
      if(receipt.state!=='VERIFIED')setError('Document is held for review. No additional upload will be sent.');
      return receipt.state==='VERIFIED';
    }catch{
      // An HTTP failure is not evidence of a failed provider mutation. Keep
      // the exact operation ID visible; list reload is read-only.
      setAttempt({op,category,name:file.name});setError('Upload not verified. Refresh documents and review the operation. Do not upload it again.');
      return false;
    }finally{inFlight.current=false;setUploading(false);onBusyChange?.(false);}
  }
  // A subsequent readback of VERIFIED is the only automatic resolution.
  useEffect(()=>{if(attempt&&rows?.some(r=>r.operationId===attempt.op&&r.state==='VERIFIED')){setAttempt(null);setError(null);}},[attempt,rows]);
  return {available,rows,loading,error,uploading,attempt,canUpload:available&&capability.canUpload===true&&!loading&&!uploading&&!!rows&&!attempt&&!rows.some(r=>r.state!=='VERIFIED'),upload,refresh:()=>{if(!inFlight.current)setReload(v=>v+1);}};
}

export function SupplierDocumentCell({setupId,category,model,blocked}){
  const [file,setFile]=useState(null);const [localError,setLocalError]=useState(null);const input=useRef(null);
  const rows=(model.rows||[]).filter(r=>r.category===category);
  if(!model.available)return null;
  const disabled=blocked||!model.canUpload;
  return <div className="bid-edit-field wide n5-supplier-documents">
    <small className="muted">Dropbox originals</small>
    {model.loading?<small role="status">Loading documents…</small>:rows.length?rows.map(r=><div key={r.operationId} className="project-information-item">
      {r.downloadAvailable?<a href={downloadPath(setupId,r)}>{r.name}</a>:<span>{r.name}</span>}
      <small>{r.state==='VERIFIED'?'Stored in Dropbox · legacy delivery not certified':`Review required (${r.state.toLowerCase()})`}</small>
    </div>):<small>{model.rows?'No Dropbox originals':'Documents unavailable'}</small>}
    {model.error&&category==='primaryConcreteFiles'&&<small role="alert">{model.error}</small>}
    {model.attempt?.category===category&&<small role="alert">{model.attempt.name} · Operation {model.attempt.op} · Review required</small>}
    {localError&&<small role="alert">{localError}</small>}
    <input ref={input} aria-label={`Select ${category} PDF`} type="file" accept="application/pdf,.pdf" disabled={disabled}
      onChange={e=>{setLocalError(null);const selected=e.target.files?.[0];try{if(selected){supplierName(selected.name);if(!selected.size||selected.size>MAX_SUPPLIER_PDF)throw Error('Choose a PDF up to 20 MiB.');}setFile(selected||null);}catch(err){e.target.value='';setFile(null);setLocalError(err.message);}}}/>
    <div className="bid-log-edit-footer-actions">
      <button type="button" className="secondary-button" disabled={disabled||!file} onClick={async()=>{if(await model.upload(category,file)){setFile(null);if(input.current)input.current.value='';}}}>{model.uploading?'Uploading…':'Upload PDF'}</button>
      {category==='primaryConcreteFiles'&&<button type="button" className="secondary-button" disabled={blocked||model.uploading||model.loading} onClick={model.refresh}>Refresh documents</button>}
    </div>
  </div>;
}
