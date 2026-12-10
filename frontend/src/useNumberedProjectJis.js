import {useEffect,useRef,useState} from 'react';
import {cancelEmptyBuildingDraft} from './projectEditorLayout.mjs';
import {requestSetup,createSetupOperationId} from './projectSetupAuthoring.mjs';
import {validateNumberedJisDetail,referenceValue} from './unnumberedProjectEditor.mjs';
import {acceptNumberedDuration} from './numberedDuration.mjs';
import {buildNumberedChanges,splitNumberedCore,acceptNumberedCore} from './numberedCore.mjs';
import {bothOwned,atomicEnabled,atomicCommand,acceptAtomicReceipt,validateAtomicStatus,validateAtomicRefresh,continuationEnabled,needsAutomaticProjectDetail,acceptAutomaticProjectDetail} from './numberedAtomicSave.mjs';
import {createRecoveryMarker,readRecoveryMarker,persistRecoveryMarker,clearRecoveryMarker,validateRecoveryStatus,atomicRejection} from './numberedAtomicRecovery.mjs';

export default function useNumberedProjectJis(jobListId,enabled,onSaved){
  const [detail,setDetail]=useState(null),[values,setValues]=useState({}),[loading,setLoading]=useState(true),[error,setError]=useState(null),[busy,setBusy]=useState(false),[review,setReview]=useState(false),[cycle,setCycle]=useState(0);
  const active=useRef(false),saving=useRef(false),uncertain=useRef(null),editEpoch=useRef(0),identity=useRef(null);
  const [receiptMissing,setReceiptMissing]=useState(false),[notice,setNotice]=useState(null);
  const [receiptPending,setReceiptPending]=useState(false);
  const [detailLoad,setDetailLoad]=useState(null);
  const detailRef=useRef(null);detailRef.current=detail;
  const draftRef=useRef(null);draftRef.current={values,epoch:editEpoch.current};
  const path=`/api/project-setups/jis/numbered/${jobListId}`;
  useEffect(()=>{active.current=true;const abort=new AbortController();identity.current=abort;setLoading(true);setError(null);setNotice(null);setReceiptMissing(false);
    async function load(){
      let next=validateNumberedJisDetail(await requestSetup(path+(cycle?'?fresh=true':''),{signal:abort.signal}),jobListId);
      if(abort.signal.aborted)return;
      setValues({});uncertain.current=null;setReceiptPending(false);setReview(false);
      if(atomicEnabled(next)&&Number.isSafeInteger(next.atomicActorEid)){
        const marker=readRecoveryMarker(next);
        if(marker){
          uncertain.current={original:next,marker};setReceiptPending(true);setReview(true);setDetail(next);
          try{
            const result=await requestSetup(path+'/atomic/recovery',{method:'POST',body:marker,signal:abort.signal});
            if(abort.signal.aborted)return;
            if(!validateRecoveryStatus(next,marker,result)){setReceiptMissing(true);setError('No receipt found yet. Check again; no write was resent.');return;}
            // Receipt is historical; fetch present values, never overlay it.
            const current=validateAtomicRefresh(next,validateNumberedJisDetail(await requestSetup(path,{signal:abort.signal}),jobListId));
            if(abort.signal.aborted)return;
            clearRecoveryMarker(next,marker);next=current;uncertain.current=null;setReceiptPending(false);setReview(false);setNotice('Previous save confirmed. Current project information loaded.');
          }catch(e){if(!abort.signal.aborted)setError('Previous save remains unconfirmed. Check its receipt; no write was resent.');return;}
        }
      }
      if(!abort.signal.aborted)setDetail(next);
    }
    load().catch(e=>{if(!abort.signal.aborted){setDetail(null);setError(e.message||'Additional project information unavailable.');}}).finally(()=>{if(!abort.signal.aborted)setLoading(false);});
    return()=>{active.current=false;abort.abort();};},[path,cycle,jobListId]);
  // Load the supplementary information automatically, without resetting the
  // form or blocking normal edits. A late response must never replace a
  // newer save, a changed project, or an unresolved receipt.
  useEffect(()=>{
    if(!needsAutomaticProjectDetail(detail,{loading,busy,review,receiptPending,enabled}))return;
    const abort=new AbortController(),scope=identity.current;
    let timedOut=false;
    const current=()=>identity.current===scope&&detailRef.current===detail&&!scope?.signal.aborted&&!saving.current;
    const timer=setTimeout(()=>{timedOut=true;abort.abort();},25000);
    setDetailLoad({detail,state:'loading'});
    async function enrich(){
      try{
        const response=await requestSetup(path+'?fresh=true',{signal:abort.signal});
        if(abort.signal.aborted||!current())return;
        const next=validateNumberedJisDetail(response,jobListId);
        let enriched;
        try{
          const draft=draftRef.current;
          // If an edit was queued but not rendered yet, use the conservative
          // default: all previously editable fields must remain editable.
          const draftKeys=draft.epoch===editEpoch.current?Object.keys(draft.values).filter(k=>JSON.stringify(draft.values[k])!==JSON.stringify(referenceValue(detail.fields.find(f=>f.key===k)))):undefined;
          enriched=acceptAutomaticProjectDetail(detail,next,draftKeys);
        }
        catch(e){
          if(current()&&!abort.signal.aborted){setReview(true);setError('Project information changed. Refresh and review before saving. Your unsaved changes are still here.');}
          return;
        }
        if(!current()||abort.signal.aborted)return;
        if(enriched)setDetail(old=>old===detail?enriched:old);
        else setDetailLoad({detail,state:'unavailable'});
      }catch(e){if(current()&&(!abort.signal.aborted||timedOut))setDetailLoad({detail,state:'unavailable'});}
      finally{clearTimeout(timer);}
    }
    void enrich();
    return()=>{clearTimeout(timer);timedOut=false;abort.abort();};
  },[detail,loading,busy,review,receiptPending,enabled,path,jobListId,cycle]);
  const detailsStatus=detail?.providerDetails==='NOT_LOADED'?(detailLoad?.detail===detail?detailLoad.state:'waiting'):'ready';
  const dirty=!!detail&&Object.keys(values).some(k=>JSON.stringify(values[k])!==JSON.stringify(referenceValue(detail.fields.find(f=>f.key===k))));
  useEffect(()=>{if(!dirty&&!review)return;const warn=e=>{e.preventDefault();e.returnValue='';};window.addEventListener('beforeunload',warn);return()=>window.removeEventListener('beforeunload',warn);},[dirty,review]);
  const canEdit=enabled&&detail?.writeEnabled===true&&(!bothOwned(detail)||atomicEnabled(detail))&&!loading&&!busy&&!review;
  // Status polling is read-only, bounded, and independent of save completion.
  // Do not hold the drawer busy or poll full provider details repeatedly.
  useEffect(()=>{
    if(!enabled||!atomicEnabled(detail)||dirty||review||busy||loading||!['SYNC_PENDING','REFRESH_REQUIRED'].includes(detail.holdReason))return;
    const abort=new AbortController(),epoch=editEpoch.current;let timer,attempts=0;
    const schedule=()=>{if(!abort.signal.aborted&&attempts<12)timer=setTimeout(check,attempts?5000:1000);};
    async function check(){
      attempts++;
      try{
        const status=await requestSetup(path+'/atomic/status',{signal:abort.signal});
        if(abort.signal.aborted||editEpoch.current!==epoch)return;
        const state=validateAtomicStatus(detail,status);
        if(state==='PENDING'){schedule();return;}
        if(state==='REVIEW'||state==='READ_ONLY'){
          setDetail(old=>old===detail?{...old,holdReason:state==='REVIEW'?'OPERATION_REVIEW':'READ_ONLY',writeEnabled:false,fields:old.fields.map(f=>({...f,editable:false}))}:old);
          return;
        }
        const next=validateAtomicRefresh(detail,validateNumberedJisDetail(await requestSetup(path,{signal:abort.signal}),jobListId));
        if(!abort.signal.aborted&&editEpoch.current===epoch)setDetail(old=>old===detail?next:old);
      }catch(e){if(!abort.signal.aborted)schedule();}
    }
    schedule();return()=>{abort.abort();clearTimeout(timer);};
  },[detail,enabled,dirty,review,busy,loading,path,jobListId]);
  function change(field,value){if(canEdit&&field.editable){editEpoch.current++;setValues(old=>({...old,[field.key]:value}));}}
  function changeMany(changes){
    if(!canEdit||Object.keys(changes).some(key=>!detail.fields.find(f=>f.key===key)?.editable))return;
    editEpoch.current++;setValues(old=>({...old,...changes}));
  }
  function cancelBuildingEdit(field){if(canEdit&&field.editable){editEpoch.current++;setValues(old=>cancelEmptyBuildingDraft(old,field));}}
  function discard(){if(!busy&&!review)setValues({});}
  function reload(){if(!busy){
    const pending=uncertain.current;
    if(pending?.marker&&receiptMissing){
      if(!window.confirm('The original receipt was not found. Dismiss this unresolved operation and review current SQL values? The original write will not be resent.'))return;
      try{clearRecoveryMarker(pending.original,pending.marker);}catch(e){setError('Unable to clear the pending receipt marker.');return;}
    }
    uncertain.current=null;setReceiptPending(false);setLoading(true);setCycle(c=>c+1);
  }}
  function confirmAtomic(original,command,body){
    const accepted=acceptAtomicReceipt(original,command,body);
    const pending=uncertain.current;
    if(pending?.marker)clearRecoveryMarker(original,pending.marker);
    uncertain.current=null;
    if(active.current){setReceiptPending(false);setReceiptMissing(false);setReview(false);setError(null);setNotice(body.result==='SQL_SAVED'?'Changes saved.':null);setDetail(accepted);setValues({});Promise.resolve().then(()=>onSaved?.()).catch(()=>{});}
    return true;
  }
  async function checkReceipt(){
    const pending=uncertain.current;if(!pending||saving.current)return false;
    saving.current=true;setBusy(true);const operationScope=identity.current;
    try{
      if(!pending.command&&pending.marker){
        const result=await requestSetup(path+'/atomic/recovery',{method:'POST',body:pending.marker});
        if(identity.current!==operationScope||operationScope?.signal.aborted)return false;
        if(!validateRecoveryStatus(pending.original,pending.marker,result)){
          setReceiptMissing(true);setError('No committed receipt found yet. Check again or explicitly reload to review. No write was resent.');return false;
        }
        const next=validateAtomicRefresh(pending.original,validateNumberedJisDetail(await requestSetup(path),jobListId));
        if(identity.current!==operationScope||operationScope?.signal.aborted)return false;
        clearRecoveryMarker(pending.original,pending.marker);uncertain.current=null;setReceiptPending(false);setReceiptMissing(false);setReview(false);setError(null);setNotice('Previous save confirmed. Current project information loaded.');setDetail(next);setValues({});Promise.resolve().then(()=>onSaved?.()).catch(()=>{});return true;
      }
      const body=await requestSetup(path+'/atomic/receipt',{method:'POST',body:pending.command});
      if(identity.current!==operationScope||operationScope?.signal.aborted)return false;
      if(body.result==='RECEIPT_NOT_FOUND'){
        if(body.operationId!==pending.command.operationId||body.jobListId!==pending.original.jobListId)throw Error('Receipt identity mismatch');
        if(active.current){setReceiptMissing(true);setError('No committed receipt found for this operation. Reload to review current values. The original write was not resent.');}
        return false;
      }
      return confirmAtomic(pending.original,pending.command,body);
    }catch(e){if(identity.current===operationScope&&!operationScope?.signal.aborted)setError('Save receipt is still unconfirmed. Check again or reload to review. No write was resent.');return false;}
    finally{saving.current=false;if(active.current)setBusy(false);}
  }
  async function save(){if(!dirty||!canEdit||saving.current)return false;let changes;
    try{changes=buildNumberedChanges(detail,values);}catch(e){setError(e.message);return false;}
    if(!Object.keys(changes).length){setValues({});return true;}
    let plan;
    try{plan=splitNumberedCore(detail,changes);}catch(e){setError(e.message);return false;}
    saving.current=true;setBusy(true);setError(null);
    if(bothOwned(detail)){
      const operationScope=identity.current;let sent=false;
      try{
        const command=atomicCommand(detail,plan,createSetupOperationId());
        let marker;
        if(continuationEnabled(detail)){
          marker=await createRecoveryMarker(detail,command);
          if(identity.current!==operationScope||operationScope?.signal.aborted)return false;
          persistRecoveryMarker(detail,marker);
        }
        uncertain.current={original:detail,command,marker};
        sent=true;let body;
        try{body=await requestSetup(path+'/atomic',{method:'POST',body:command});}
        catch(e){
          // Only classify the initial authenticated POST rejection. Receipt
          // validation/storage failures below must remain uncertain.
          const rejection=atomicRejection(e);
          if(!rejection)throw e;
          if(identity.current!==operationScope||operationScope?.signal.aborted)return false;
          if(marker)clearRecoveryMarker(detail,marker);
          uncertain.current=null;setReceiptPending(false);setReceiptMissing(false);
          setReview(rejection.review);setError(rejection.message);return false;
        }
        if(identity.current!==operationScope||operationScope?.signal.aborted)return false;
        return confirmAtomic(detail,command,body);
      }catch(e){if(identity.current===operationScope&&!operationScope?.signal.aborted){if(sent){setReview(true);setReceiptPending(!!uncertain.current);setError('SQL save could not be confirmed. Check the original receipt or reload to review. No write was resent.');}else{setError('Save not sent: '+(e.message||'receipt recovery unavailable'));}}return false;}
      finally{saving.current=false;if(active.current)setBusy(false);}
    }
    let providerSaved=false,durationAttempted=false,coreAttempted=false,accepted=detail;
    try{
      if(Object.keys(plan.provider).length){
        const body=await requestSetup(path,{method:'PATCH',body:{operationId:createSetupOperationId(),expectedRevision:detail.revision,expectedEntryId:detail.cognitoEntryId,expectedVersion:detail.entryVersion,changes:plan.provider}});
        accepted=validateNumberedJisDetail(body.detail,jobListId);
        if(!['VERIFIED','NO_CHANGE'].includes(body.result)||accepted.cognitoEntryId!==detail.cognitoEntryId||accepted.jobNumber!==detail.jobNumber||accepted.entryVersion!==detail.entryVersion+(body.result==='VERIFIED'?1:0))throw Error('Receipt mismatch');
        providerSaved=true;
        if(active.current){setDetail(accepted);setValues(old=>Object.fromEntries(Object.entries(old).filter(([key])=>!Object.hasOwn(plan.provider,key))));Promise.resolve().then(()=>onSaved?.()).catch(()=>{});}
      }
      if(plan.core){
        if(!active.current)throw Error('Editor closed');
        // Do not silently rebase a stale core delta after supplemental saves.
        coreAttempted=true;
        if(accepted.coreAuthority?.revision!==plan.core.expectedCoreRevision)throw Error('Core revision changed');
        const result=await requestSetup(`/api/active-projects/${jobListId}`,{method:'PUT',body:plan.core});
        accepted=acceptNumberedCore(accepted,plan.core,result);
      }
      if(plan.duration){
        // Retain the original SQL version, even after a successful provider lane.
        // No resending, invented Cognito version, or downgrade to provider PATCH.
        durationAttempted=true;
        const result=await requestSetup(`/api/active-projects/${jobListId}`,{method:'PUT',body:plan.duration});
        accepted=acceptNumberedDuration(accepted,plan.duration,result);
      }
      if(active.current){setDetail(accepted);setValues({});if(plan.core||plan.duration||!providerSaved)Promise.resolve().then(()=>onSaved?.()).catch(()=>{});}return true;
    }catch(e){if(active.current){setReview(true);setError(`${providerSaved?'Supplemental fields saved. ':''}${coreAttempted?'Core SQL save not confirmed. ':durationAttempted?'Duration save not confirmed. ':providerSaved?'Remaining core edits were not sent. ':'Supplemental save not verified. '}Reload details before another save. No write was replayed.`);}return false;}
    finally{saving.current=false;if(active.current)setBusy(false);}
  }
  return {detail,values,loading,error,busy,review,dirty,canEdit,change,changeMany,cancelBuildingEdit,discard,reload,save,receiptPending,checkReceipt,notice,detailsStatus};
}
