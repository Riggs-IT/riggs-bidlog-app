import { useEffect, useRef, useState } from "react";
import "./ProjectNumbering.css";
import { sqlReviewClear } from "./projectNumberingReview.mjs";
import {validateNumberingStatus, numberingStateLabel} from "./projectNumberingStatus.mjs";

export default function ProjectNumbering({enabled}) {
  const [review, setReview] = useState(null);
  const [journal, setJournal] = useState(null);
  const [journalError, setJournalError] = useState("");
  const [number, setNumber] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const current = useRef(null);
  async function load(proposed = "") {
    if (!enabled) return;
    current.current?.abort();
    const controller = new AbortController();
    current.current = controller;
    setReview(null); setJournal(null); setJournalError(""); setError(""); setLoading(true);
    try {
      const qs = proposed ? "?" + new URLSearchParams({ proposedJobNumber: proposed }) : "";
      const opts = {signal: controller.signal, credentials: "same-origin", cache: "no-store"};
      const [statusResult, reviewResult] = await Promise.allSettled([
        fetch("/api/accounting/project-numbering/status",opts),
        fetch("/api/accounting/project-numbering/review" + qs, opts)
      ]);
      if(controller.signal.aborted)return;
      if([statusResult,reviewResult].some(r=>r.status==="fulfilled"&&r.value.status===401)){
        window.location.replace("/accounting?auth_error=application_updated");return;
      }
      try {
        if(statusResult.status!=="fulfilled"||!statusResult.value.ok)throw new Error("Numbering journal unavailable.");
        const status = validateNumberingStatus(await statusResult.value.json());
        if(!controller.signal.aborted)setJournal(status);
      } catch(e) {
        if(!controller.signal.aborted)setJournalError(e.message||"Numbering journal unavailable.");
      }
      if(reviewResult.status!=="fulfilled"||!reviewResult.value.ok)throw new Error(reviewResult.value?.status===422?"Check the job number format.":"Numbering review unavailable.");
      const result=await reviewResult.value.json();
      if (!Array.isArray(result.items) || result.items.length > 1 || result.assignmentEnabled !== false || result.providerVerifiedNow !== false) throw new Error("Unexpected numbering review response.");
      if (!controller.signal.aborted) setReview(result);
    } catch (e) {
      if (!controller.signal.aborted) setError(e.message || "Numbering review unavailable.");
    } finally { if (!controller.signal.aborted) setLoading(false); }
  }
  useEffect(() => { if (enabled) void load(); return () => current.current?.abort(); }, [enabled]);
  if (!enabled) return <section className="workspace-card numbering-card"><h1>Project Numbering</h1><p>Numbering review is limited to the authorized pilot. Assignment is not enabled yet.</p></section>;
  const row = journal?.state === "ABSENT" ? review?.items?.[0] : null;
  const ready = sqlReviewClear(row) && (!row?.proposedNumber || row.numberConflicts === 0);
  return <div className="numbering-workspace">
    <div className="page-heading"><div><div className="eyebrow">ACCOUNTING</div><h1>Project Numbering</h1><p>Check the project information and proposed Job Number. Assignment is not available yet.</p></div><button type="button" className="secondary-button" onClick={() => load()} disabled={loading}>Refresh</button></div>
    {loading && <p role="status">Checking project information…</p>}
    {error && <section role="alert" className="alert error-alert">{error}</section>}
    {journalError && <section role="alert" className="alert error-alert">{journalError} Assignment remains disabled.</section>}
    {journal && journal.state!=="ABSENT" && <section className="workspace-card numbering-card" aria-label="Numbering operation status">
      <div className="card-heading"><div><span className="card-eyebrow">NUMBERING OPERATION</span><h2>{numberingStateLabel(journal.state)}</h2><p>Job Number: {journal.jobNumber}</p></div></div>
      <dl className="numbering-metrics"><div><dt>Reference</dt><dd>{journal.operationId}</dd></div><div><dt>Saved setup version</dt><dd>{journal.draftRevision}</dd></div><div><dt>Linked project record</dt><dd>{journal.jobListId??"Not established"}</dd></div></dl>
      <p className="numbering-note">{journal.state==="PROMOTED"?"Project linked. Folder, documents and other project updates are checked separately.":"Refresh to read the durable operation. Do not submit another number or repeat an uncertain provider request."}</p>
    </section>}
    {journal?.state==="ABSENT" && review && !row && <section className="workspace-card">No projects awaiting numbering in the authorized pilot.</section>}
    {row && <article className="workspace-card numbering-card">
      <label className="numbering-project-select">Project awaiting numbering
        <select value={row.setupId} disabled aria-label="Project awaiting numbering (one authorized pilot)">
          <option value={row.setupId}>{row.setupNameAtCreation} · Bid {row.originalBidLogId}</option>
        </select>
      </label>
      <div className="card-heading"><div><span className="card-eyebrow">AWAITING JOB NUMBER</span><h2>{row.setupNameAtCreation}</h2><p>Setup name at creation · Bid {row.originalBidLogId} · Form19 {row.cognitoEntryId}</p></div><span className={ready ? "numbering-pass" : "numbering-hold"}>{ready ? "Ready for number review" : "Review required"}</span></div>
      <dl className="numbering-metrics"><div><dt>Metric ID</dt><dd>{row.metricId ?? "—"}</dd></div><div><dt>Current SF</dt><dd>{row.currentSF ?? "—"}</dd></div><div><dt>Current CY</dt><dd>{row.currentCY ?? "—"}</dd></div><div><dt>Current panels</dt><dd>{row.currentPanels ?? "—"}</dd></div><div><dt>Last verified project version</dt><dd>{row.latestVerifiedVersion ?? "—"}</dd></div></dl>
      <dl className="numbering-checks">{[["Creation identity",row.verifiedCreation],["Award metrics",row.metricsReady],["Group binding",row.verifiedGroup],["Folder binding",row.verifiedFolder],["Editor clear",row.editorOpen],["Service receipts clear",row.unresolvedServices===0],["PDF delivery",row.pendingDeliveries===0],["No numbered identity yet",row.existingEntryRows===0 && row.existingAwardLinks===0]].map(([name,ok])=><div key={name}><dt>{name}</dt><dd className={ok?"numbering-pass":"numbering-hold"}>{ok?"Verified":"Review"}</dd></div>)}</dl>
      <p>{row.verifiedDeliveries} of {row.verifiedDocuments} stored PDFs associated with Cognito. Existing Contracts flow delivery is not certified by this count.</p>
      <form className="numbering-number" onSubmit={event=>{event.preventDefault();void load(number);}}><label>Proposed job number<input value={number} maxLength={50} required onChange={e=>setNumber(e.target.value)} /></label><button className="secondary-button" type="submit" disabled={loading||!number.trim()||number.trim()!==number}>Check number</button></form>
      {row.proposedNumber && row.proposedNumber===number && <p role="status">{row.numberConflicts ? "Existing Riggs identity conflicts: "+row.numberConflicts : "No existing Riggs identity conflicts found."} Foundation matches: {row.foundationMatches}. This is not a reservation or permission to assign.</p>}
      <p className="numbering-note">Number assignment is not available yet. Existing project documents and services must be preserved when numbering is enabled.</p>
      <button className="primary-button" type="button" disabled>Assign Job Number (not enabled)</button>
    </article>}
  </div>;
}
