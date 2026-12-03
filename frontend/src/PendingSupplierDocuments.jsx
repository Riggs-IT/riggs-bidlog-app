import {useEffect,useRef,useState} from 'react';
import {SUPPLIER_CATEGORIES,MAX_SUPPLIER_PDF,listDocuments,uploadDocument,cancelDocument,downloadPath,supplierName,supplierUploadBlock,hasUnlistedAttachments} from './supplierDocuments.mjs';
import {createSetupOperationId} from './projectSetupAuthoring.mjs';
import './PendingSupplierDocuments.css';

// One bounded transfer lane, independent of ordinary editor controls. Cancel is
// acknowledged by SQL before ARM; aborting a request alone is NOT cancellation.
export function useSupplierDocuments(setupId,capability,cycle,onBusyChange){
  const available=capability?.available===true;
  const [rows,setRows]=useState(null),[error,setError]=useState(null),[loading,setLoading]=useState(false),[active,setActive]=useState(null),[attempt,setAttempt]=useState(null);
  const transfer=useRef(null),scope=useRef(setupId);scope.current=setupId;
  const update=(job,patch)=>{Object.assign(job,patch);if(scope.current===job.setupId&&transfer.current===job)setActive({...job});};
  async function readback(sid){const r=await listDocuments(sid);if(scope.current===sid)setRows(r);return r;}
  useEffect(()=>{
    setRows(null);
    if(!available){setLoading(false);return;}
    const controller=new AbortController();setLoading(true);
    listDocuments(setupId,{signal:controller.signal}).then(r=>{if(!controller.signal.aborted)setRows(r);}).catch(()=>{if(!controller.signal.aborted)setError('Document list unavailable.');}).finally(()=>{if(!controller.signal.aborted)setLoading(false);});
    return ()=>controller.abort();
  },[setupId,available,cycle]);
  useEffect(()=>{setAttempt(null);setError(null);},[setupId,available]);
  const unresolved=rows?.some(r=>r.state==='ARMED'||r.state==='OBSERVED')===true;
  // Passive status refresh only while a receipt is unresolved; no resend.
  useEffect(()=>{
    if(!available||(!attempt&&!unresolved))return;
    let stopped=false,timer,checks=0;const poll=async()=>{
      try{const current=await listDocuments(setupId);if(stopped)return;setRows(current);
        if(attempt&&current.some(r=>r.operationId===attempt.op&&r.state==='VERIFIED')){setAttempt(null);setError(null);return;}
      }catch{/* preserve last verified view */}
      if(!stopped&&++checks<24)timer=setTimeout(poll,5000);
    };timer=setTimeout(poll,5000);return()=>{stopped=true;clearTimeout(timer);};
  },[setupId,available,attempt,unresolved]);
  async function cancel(job,automatic=false){
    if(job.cancelled||job.cancelling)return false;
    update(job,{cancelling:true,status:'Cancelling…'});
    try{
      const result=await cancelDocument(job.setupId,job.op);
      if(result==='CANCELLED'){
        update(job,{cancelled:true,status:'Cancelled'});job.controller.abort();
        if(scope.current===job.setupId){setAttempt(null);setError(automatic?'Upload did not complete. You can select the file again.':null);}
        return true;
      }
      update(job,{tooLate:true,status:'Finishing upload…'});return false;
    }catch{
      update(job,{status:'Checking upload…'});
      if(scope.current===job.setupId)setError('Cancellation could not be verified. The original upload may still complete.');
      return false;
    }finally{update(job,{cancelling:false});}
  }
  async function upload(category,file){
    if(transfer.current||!available||capability.canUpload!==true||loading||!rows||rows.some(r=>r.state!=='VERIFIED')||attempt)return false;
    let op;try{supplierName(file.name);if(!file.size||file.size>MAX_SUPPLIER_PDF||!SUPPLIER_CATEGORIES.has(category))throw Error('Choose a PDF up to 20 MiB.');op=createSetupOperationId();}
    catch(e){setError(e.message);return false;}
    const job={setupId,op,category,name:file.name,controller:new AbortController(),status:'Uploading…',cancelled:false,cancelling:false,tooLate:false};
    transfer.current=job;setActive({...job});onBusyChange?.(true);setError(null);
    try{
      const receipt=await uploadDocument(setupId,category,file,{op,signal:job.controller.signal});
      if(scope.current===setupId){setRows(old=>[receipt,...(old||[]).filter(r=>r.operationId!==op)]);if(receipt.state!=='VERIFIED')setError('This file requires review.');}
      return receipt.state==='VERIFIED';
    }catch{
      // Atomically close an unarmed request instead of leaving a client-only
      // lock after a benign validation/collision failure. If ARM won, preserve it.
      if(!job.cancelled&&!job.tooLate&&!job.cancelling)await cancel(job,true);
      if(!job.cancelled){
        let current=null;try{current=await readback(setupId);}catch{}
        if(scope.current===setupId){
          const receipt=current?.find(r=>r.operationId===op);
          if(receipt?.state==='VERIFIED'){setError(null);return true;}
          if(!receipt)setAttempt({op,category,name:file.name});
          setError('Upload outcome requires review. No second file was sent.');
        }
      }
      return false;
    }finally{
      if(transfer.current===job){transfer.current=null;setActive(null);onBusyChange?.(false);}
    }
  }
  const blockReason=supplierUploadBlock({available,canUpload:capability?.canUpload===true,loading,active,rows,attempt});
  return {available,rows,loading,error,active,attempt,blockReason,canUpload:!blockReason,upload,cancel:()=>{const job=transfer.current;if(job&&!job.tooLate)void cancel(job);}};
}

export function SupplierDocumentCell({setupId,category,model,blocked,legacyMetadata,holdReason}){
  const input=useRef(null);
  const rows=(model.rows||[]).filter(r=>r.category===category);
  const active=model.active?.category===category?model.active:null;
  if(!model.available)return null;
  const disabled=blocked||!model.canUpload;
  return <div className="n5-supplier-documents">
    {model.loading?<small className="muted" role="status">Loading documents…</small>:rows.map(r=><div key={r.operationId} className="n5-document-file">
      <span className="n5-document-icon" aria-hidden="true">PDF</span><div className="n5-document-description">
      {r.downloadAvailable?<a href={downloadPath(setupId,r)}>{r.name}</a>:<span>{r.name}</span>}
      <small>{r.state==='VERIFIED'?`${Math.max(1,Math.round(r.size/1024))} KB · Stored`:'Review required'}</small></div>
    </div>)}
    {active&&<div className="n5-document-file" role="status"><span className="n5-document-spinner" aria-hidden="true"/><div className="n5-document-description"><span>{active.name}</span><small>{active.status}</small></div>
      <button type="button" className="n5-document-cancel" aria-label="Cancel upload" title={active.tooLate?'Upload already committed to delivery':'Cancel upload before delivery'} disabled={active.cancelling||active.tooLate||active.cancelled} onClick={model.cancel}>×</button></div>}
    {model.error&&(active||model.attempt?.category===category||category==='primaryConcreteFiles')&&<small role="alert" className="n5-document-message">{model.error}</small>}
    {model.attempt?.category===category&&<small role="alert">{model.attempt.name} · Operation {model.attempt.op}</small>}
    {category==='primaryConcreteFiles'&&!active&&disabled&&<small role="status" className="n5-document-message">{holdReason?`Uploads paused: ${holdReason.replaceAll('_',' ').toLowerCase()}.`:model.blockReason||'Finish or save other project edits before uploading.'}</small>}
    {model.rows&&hasUnlistedAttachments(legacyMetadata,rows)&&<small role="status" className="n5-document-message">An existing attachment is not represented in this list. Review required.</small>}
    <input ref={input} className="n5-document-input" aria-label={`Select ${category} PDF`} type="file" accept="application/pdf,.pdf" disabled={disabled}
      onChange={e=>{const file=e.target.files?.[0];e.target.value='';if(file)void model.upload(category,file);}}/>
    {!active&&<button type="button" className="n5-document-picker" disabled={disabled} onClick={()=>input.current?.click()}><span aria-hidden="true">＋</span> Add PDF</button>}
  </div>;
}
