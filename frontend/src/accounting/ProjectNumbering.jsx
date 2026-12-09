import { useEffect, useRef, useState } from "react";
import "./ProjectNumbering.css";
import {AccountingReport} from "./AccountingReport.jsx";
import {RefreshButton} from "../ViewControls.jsx";
import { sqlReviewClear } from "./projectNumberingReview.mjs";
import { NumberingProjectSummary, NumberingProjectContacts } from "./NumberingProjectSummary.jsx";
import {validateNumberingStatus, numberingStateLabel} from "./projectNumberingStatus.mjs";
import {validateControl,canAssign,commandBody,receiptMatches,pendingKey,validatePending} from "./projectNumberingCommand.mjs";

export default function ProjectNumbering({title,onClose,enabled,assignmentEnabled=false,onBusy=()=>{}}) {
  const [review, setReview] = useState(null);
  const [journal, setJournal] = useState(null);
  const [journalError, setJournalError] = useState("");
  const [number, setNumber] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [control,setControl]=useState(null);
  const [pending,setPending]=useState(null);
  const [sending,setSending]=useState(false);
  const [commandError,setCommandError]=useState("");
  const [storageReady,setStorageReady]=useState(false);
  const inFlight=useRef(false);
  const current = useRef(null);
  const summaryRequest = useRef(null);
  const [summary,setSummary]=useState(null);
  const [summaryError,setSummaryError]=useState('');
  const [summaryLoading,setSummaryLoading]=useState(false);
  async function loadSummary(){
    if(!enabled)return;
    summaryRequest.current?.abort();
    const controller=new AbortController();summaryRequest.current=controller;
    setSummary(null);setSummaryError('');setSummaryLoading(true);
    try{
      const response=await fetch('/api/accounting/project-numbering/summary',{signal:controller.signal,credentials:'same-origin',cache:'no-store'});
      if(!response.ok)throw new Error('Project details could not be loaded. Refresh to retry.');
      const result=await response.json();
      if(!controller.signal.aborted)setSummary(result);
    }catch(e){if(!controller.signal.aborted)setSummaryError('Project details could not be loaded. Refresh to retry.');}
    finally{if(!controller.signal.aborted)setSummaryLoading(false);}
  }
  useEffect(()=>{
    if(!assignmentEnabled)return;
    try {
      const raw=sessionStorage.getItem(pendingKey);
      if(raw){const saved=validatePending(JSON.parse(raw));setPending(saved);setNumber(saved.jobNumber);}
      setStorageReady(true);
    }catch {setCommandError("An earlier numbering request needs review. Assignment is unavailable in this session.");}
  },[assignmentEnabled]);
  async function load(proposed = "") {
    if (!enabled) return;
    current.current?.abort();
    const controller = new AbortController();
    current.current = controller;
    setReview(null); setJournal(null); setControl(null); setJournalError(""); setError(""); setLoading(true);
    try {
      const qs = proposed ? "?" + new URLSearchParams({ proposedJobNumber: proposed }) : "";
      const opts = {signal: controller.signal, credentials: "same-origin", cache: "no-store"};
      const [statusResult, reviewResult, controlResult] = await Promise.allSettled([
        fetch("/api/accounting/project-numbering/status",opts),
        fetch("/api/accounting/project-numbering/review" + qs, opts),
        assignmentEnabled ? fetch("/api/accounting/project-numbering/control",opts) : Promise.resolve(null)
      ]);
      if(controller.signal.aborted)return;
      if([statusResult,reviewResult,controlResult].some(r=>r.status==="fulfilled"&&r.value?.status===401)){
        window.location.replace("/accounting?auth_error=application_updated");return;
      }
      try {
        if(statusResult.status!=="fulfilled"||!statusResult.value.ok)throw new Error("Numbering journal unavailable.");
        const status = validateNumberingStatus(await statusResult.value.json());
        if(!controller.signal.aborted){setJournal(status);
          if(assignmentEnabled&&status.state!=="ABSENT"){
            const raw=sessionStorage.getItem(pendingKey);
            if(raw&&receiptMatches(status,validatePending(JSON.parse(raw)))){sessionStorage.removeItem(pendingKey);setPending(null);}
          }
        }
      } catch(e) {
        if(!controller.signal.aborted)setJournalError(e.message||"Numbering journal unavailable.");
      }
      if(assignmentEnabled){
        if(controlResult.status!=="fulfilled"||!controlResult.value?.ok)throw new Error("Numbering control unavailable; assignment remains disabled.");
        const value=validateControl(await controlResult.value.json());
        if(!controller.signal.aborted)setControl(value);
      }
      if(reviewResult.status!=="fulfilled"||!reviewResult.value.ok)throw new Error(reviewResult.value?.status===422?"Check the job number format.":"Numbering review unavailable.");
      const result=await reviewResult.value.json();
      if (!Array.isArray(result.items) || result.items.length > 1 || result.assignmentEnabled !== false || result.providerVerifiedNow !== false) throw new Error("Unexpected numbering review response.");
      if (!controller.signal.aborted) setReview(result);
    } catch (e) {
      if (!controller.signal.aborted) setError(e.message || "Numbering review unavailable.");
    } finally { if (!controller.signal.aborted) setLoading(false); }
  }
  useEffect(() => { if (enabled) void load(); return () => current.current?.abort(); }, [enabled,assignmentEnabled]);
  useEffect(()=>{if(enabled)void loadSummary();return()=>summaryRequest.current?.abort();},[enabled]);
  async function assign(){
    if(!assignmentEnabled||inFlight.current||loading||!storageReady||!canAssign(control,journal,review?.items?.[0],number))return;
    if(!window.confirm(`Reserve Job Number ${number} for this existing test project?`))return;
    inFlight.current=true;setSending(true);onBusy(true);setCommandError("");
    try{
      // Persist the exact request before sending. An unknown result is never
      // an invitation to generate another operation ID or automatically retry.
      const raw=sessionStorage.getItem(pendingKey);
      const existing=raw?validatePending(JSON.parse(raw)):null;
      const body=commandBody(review.items[0],number,existing,existing?null:crypto.randomUUID());
      sessionStorage.setItem(pendingKey,JSON.stringify(body));setPending(body);
      const result=await fetch("/api/accounting/project-numbering/requests",{method:"POST",credentials:"same-origin",cache:"no-store",headers:{"Content-Type":"application/json","X-Riggs-Accounting-Write":"1"},body:JSON.stringify(body)});
      if(result.status!==202)throw new Error("Numbering not confirmed. Refresh the durable status before retrying the same request.");
      const receipt=validateNumberingStatus(await result.json());
      if(!receiptMatches(receipt,body))throw new Error("Numbering receipt mismatch. Review required.");
      sessionStorage.removeItem(pendingKey);setPending(null);setJournal(receipt);setControl(null);setReview(null);
    }catch(e){setCommandError(e.message||"Numbering status unknown. Refresh before any retry.");setControl(null);}
    finally{inFlight.current=false;setSending(false);onBusy(false);}
  }
  if (!enabled) return <AccountingReport eyebrow="ACCOUNTING / PROJECTS" title={title} subtitle="Awaiting Job Number" backLabel="Back to Projects" onClose={onClose}><p>Numbering review is limited to the authorized pilot. Assignment is not enabled yet.</p></AccountingReport>;
  const row = journal?.state === "ABSENT" ? review?.items?.[0] : null;
  const checkedCurrentNumber = !!row?.proposedNumber && row.proposedNumber === number;
  const ready = sqlReviewClear(row) && (!checkedCurrentNumber || (row.numberConflicts === 0 && row.foundationMatches === 0));
  const assignReady=assignmentEnabled&&storageReady&&!sending&&!loading&&canAssign(control,journal,row,number)&&(!pending||(pending.jobNumber===number&&pending.expectedRevision===row?.draftRevision));
  return <AccountingReport eyebrow="ACCOUNTING / PROJECTS" title={title} subtitle="Awaiting Job Number" backLabel="Back to Projects" onClose={onClose} saving={sending} headerActions={<RefreshButton label="Refresh project details" busy={loading||summaryLoading} disabled={sending} onClick={()=>{void load(pending?.jobNumber??number);void loadSummary();}}/>}><div className="numbering-workspace">
    <div className="numbering-heading"><span className={ready?"numbering-pass":"numbering-note"} role="status">{loading?"Checking job number…":row?(ready?"Ready for number review":"Project setup needs attention before assignment"):"Job number review"}</span></div>
    {commandError&&<p role="alert" className="alert error-alert">{commandError}</p>}
    {pending&&journal?.state==="ABSENT"&&<p role="status">An earlier request for {pending.jobNumber} is retained. Check its status before retrying that number.</p>}
    {error&&<p role="alert" className="alert error-alert">{error}</p>}
    {journalError&&<p role="alert" className="alert error-alert">{journalError} Assignment remains disabled.</p>}
    {journal&&journal.state!=="ABSENT"&&<section className="completed-closeout-section numbering-card"><h3>{numberingStateLabel(journal.state)}</h3><p>Job Number: <strong>{journal.jobNumber}</strong></p><p className="numbering-note">{journal.state==="PROMOTED"?"Project linked. Remaining project updates are checked separately.":"Refresh for the latest status. Do not submit another number while this request is being processed."}</p></section>}
    {journal?.state==="ABSENT"&&review&&!row&&<p>No projects awaiting numbering in the authorized scope.</p>}
    {row&&<>
      <NumberingProjectSummary row={row} summary={summary} summaryError={summaryError} summaryLoading={summaryLoading}/>
      <section className="accounting-number-action" aria-label="Assign Job Number">
        <div className="completed-section-heading"><h3>Assign Job Number</h3></div>
        <form className="numbering-number" onSubmit={event=>{event.preventDefault();void load(number);}}><label>Proposed job number<input value={number} maxLength={50} required disabled={sending||!!pending} onChange={e=>setNumber(e.target.value)}/></label><button className="secondary-button" type="submit" disabled={loading||sending||!number.trim()||number.trim()!==number}>Check number</button></form>
        {checkedCurrentNumber&&<p role="status" className={row.numberConflicts||row.foundationMatches?"numbering-hold":"numbering-pass"}>{row.numberConflicts||row.foundationMatches?"This number requires review. An existing Riggs or Foundation record matches it.":"No existing Riggs or Foundation number conflicts found."}</p>}
        {!ready&&<p className="numbering-note">Contact the project team if the project is not ready for assignment.</p>}
        {assignmentEnabled?<><button className="primary-button" type="button" disabled={!assignReady} onClick={assign}>{sending?"Submitting…":pending?"Retry same numbering request":"Assign Job Number"}</button>{control?.mode&&control.mode!=="APP"&&<p className="numbering-note">Number assignment is currently unavailable.</p>}</>:<p className="numbering-note">Number assignment is not enabled yet. Checking a number does not reserve it.</p>}
      </section>
      <NumberingProjectContacts row={row} summary={summary}/>
    </>}
  </div></AccountingReport>;
}
