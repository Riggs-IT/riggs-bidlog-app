import {useCallback,useEffect,useMemo,useRef,useState} from 'react';
import FloatingEditorShell from '../FloatingEditorShell.jsx';
import ProjectNumbering from './ProjectNumbering.jsx';
import {projectKey,numberedRows,pendingProject,attentionItems,filteredProjects,reviewLabel,projectStatus,reviewStatus} from './accountingProjects.mjs';
import './AccountingProjects.css';

const tabs=[['all','All Projects'],['numbering','Awaiting Job Number'],['active','Active'],['retention','Retention'],['completed','Completed']];
const val=x=>x===null||x===undefined||x===''?'—':String(x);
async function get(path,signal){
  const response=await fetch(path,{signal,credentials:'same-origin',cache:'no-store',headers:{Accept:'application/json'}});
  if(!response.ok)throw new Error(response.status===401?'Sign in again to continue.':'Project information unavailable.');
  return response.json();
}
// One shared data fetch for the Projects page and notification bell; no data
// from the Bid Log endpoints, no provider writes and no background polling.
export function useAccountingProjects(user){
  const enabled=user?.projectsEnabled===true;
  const review=user?.numberingReviewEnabled===true;
  const [state,setState]=useState({rows:[],loading:false,errors:[],loaded:false});
  const request=useRef(null);
  const refresh=useCallback(async()=>{
    request.current?.abort();
    if(!enabled)return;
    const ctrl=new AbortController();request.current=ctrl;
    setState({rows:[],loading:true,errors:[],loaded:false});
    const numbered=get('/api/accounting/projects',ctrl.signal).then(numberedRows);
    const pending=review?Promise.all([get('/api/accounting/project-numbering/review',ctrl.signal),get('/api/accounting/project-numbering/status',ctrl.signal)]).then(([r,s])=>pendingProject(r,s)):Promise.resolve(null);
    const [a,b]=await Promise.allSettled([numbered,pending]);
    if(ctrl.signal.aborted)return;
    const rows=a.status==='fulfilled'?a.value:[];
    const errors=[];
    if(a.status==='rejected')errors.push('Numbered projects could not be loaded.');
    if(b.status==='rejected')errors.push('Projects awaiting a Job Number could not be checked.');
    if(b.status==='fulfilled'&&b.value)rows.unshift(b.value);
    setState({rows,loading:false,errors,loaded:true});
  },[enabled,review,user?.eid]);
  useEffect(()=>{void refresh();return()=>request.current?.abort();},[refresh]);
  return {...state,enabled,review,refresh,attention:attentionItems(state.rows)};
}

export function AccountingNotificationBell({projects,disabled,onSelect}){
  const [open,setOpen]=useState(false), ref=useRef(null);
  useEffect(()=>{
    if(!open)return;
    const close=e=>{if(e.type==='keydown'?e.key==='Escape':!ref.current?.contains(e.target))setOpen(false);};
    document.addEventListener('pointerdown',close);document.addEventListener('keydown',close);
    return()=>{document.removeEventListener('pointerdown',close);document.removeEventListener('keydown',close);};
  },[open]);
  if(!projects.enabled)return null;
  const count=projects.attention.length;
  return <div className="notification-center" ref={ref}>
    <button className={'notification-button'+(count?' has-attention':'')} type="button" title="Notifications" aria-label={`${count} known Accounting notifications`} aria-expanded={open} disabled={disabled} onClick={()=>{setOpen(!open);if(!open)void projects.refresh();}}>
      <svg aria-hidden="true" viewBox="0 0 24 24"><path d="M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9M10 21h4"/></svg>
      {count>0&&<span className="notification-count">{count>99?'99+':count}</span>}
    </button>
    {open&&<div className="notification-panel"><div className="notification-panel-header"><div><span>NOTIFICATIONS</span><strong>{projects.loading?'Checking…':`${count} need attention`}</strong></div><button className="secondary-button" type="button" disabled={projects.loading} onClick={()=>void projects.refresh()}>Refresh</button></div>
      {projects.errors.length>0&&<p className="notification-message error">Some project checks are unavailable.</p>}
      {!projects.review&&<p className="notification-message">Job Number review is not available to this account.</p>}
      <div className="notification-list">{projects.attention.map(item=><div className="notification-item" key={item.key}><button type="button" className="accounting-attention-link" disabled={disabled} onClick={()=>{setOpen(false);onSelect(item.key);}}><strong>{val(item.jobNumber)} · {val(item.jobName)}</strong><span>{item.reason}</span></button></div>)}</div>
      {!projects.loading&&!count&&!projects.errors.length&&<div className="notification-empty">No known projects need attention.</div>}
    </div>}
  </div>;
}

function RetentionReview({row,canEdit,onSaved,onDirty,onBusy}){
  const initial=()=>({reviewState:row.reviewState??'FOLLOW_UP',followUpDate:row.followUpDate??'',notes:row.reviewNotes??''});
  const [form,setForm]=useState(initial),[busy,setBusy]=useState(false),[error,setError]=useState(''),[uncertain,setUncertain]=useState(false);
  const dirty=form.reviewState!==initial().reviewState||form.followUpDate!==initial().followUpDate||form.notes!==initial().notes;
  useEffect(()=>{onDirty(dirty);return()=>onDirty(false);},[dirty,onDirty]);
  const change=(key,value)=>setForm(old=>({...old,[key]:value,...(key==='reviewState'&&value==='REVIEWED'?{followUpDate:''}:{})}));
  async function save(event){
    event.preventDefault();if(!canEdit||!dirty||busy||uncertain||!form.notes.trim()||(form.reviewState==='FOLLOW_UP'&&!form.followUpDate))return;
    if(!globalThis.crypto?.randomUUID){setError('Use the secure Microsoft sign-in site to save.');return;}
    const operationId=crypto.randomUUID();setBusy(true);onBusy(true);setError('');
    try{
      const body={...form,followUpDate:form.reviewState==='FOLLOW_UP'?form.followUpDate:null,notes:form.notes.trim(),jobNumber:row.jobNumber,expectedRevision:row.reviewRevision,operationId};
      const result=await fetch(`/api/accounting/projects/${row.jobListId}/retention-review`,{method:'POST',credentials:'same-origin',headers:{'Content-Type':'application/json','X-Riggs-Accounting-Write':'1'},body:JSON.stringify(body)});
      if(!result.ok){if([403,404,409,422].includes(result.status)){setError(result.status===409?'This project changed. Close and refresh before editing.':'Save was rejected. Check access and values.');if(result.status===409)setUncertain(true);return;}throw new Error('Uncertain save');}
      const receipt=await result.json();if(receipt.jobListId!==row.jobListId||receipt.operationId!==operationId||receipt.revision!==row.reviewRevision+1)throw new Error('Unverified save');
      onDirty(false);onSaved();
    }catch{setUncertain(true);setError('Could not confirm the save. Close and refresh the project before trying again.');}
    finally{setBusy(false);onBusy(false);}
  }
  return <section className="panel accounting-project-section"><h3>Retention follow-up</h3><p className="muted">Track Accounting follow-up and review notes here. Reviewed does not mean retention was received or paid. No Foundation or Cognito payment status is changed.</p>
    <p><strong>{reviewLabel(row)}</strong>{row.reviewedAtUTC&&<> · Last saved {new Date(row.reviewedAtUTC).toLocaleString()}</>}</p>
    {row.reviewIdentityChanged&&<p role="alert">The project number changed. IT must reconcile the previous review before editing.</p>}
    {!canEdit?<dl className="accounting-project-details"><div><dt>Follow-up date</dt><dd>{val(row.followUpDate)}</dd></div><div><dt>Notes</dt><dd>{val(row.reviewNotes)}</dd></div><div><dt>Last reviewed by EID</dt><dd>{val(row.reviewedByEid)}</dd></div></dl>:
    <form className="accounting-review-form" onSubmit={save}><label>Review status<select value={form.reviewState} onChange={e=>change('reviewState',e.target.value)} disabled={busy||uncertain}><option value="FOLLOW_UP">Follow-up needed</option><option value="REVIEWED">Reviewed</option></select></label>
      {form.reviewState==='FOLLOW_UP'&&<label>Follow-up date<input type="date" value={form.followUpDate} onChange={e=>change('followUpDate',e.target.value)} required disabled={busy||uncertain}/></label>}
      <label className="accounting-review-notes">Review notes<textarea value={form.notes} onChange={e=>change('notes',e.target.value)} maxLength={1000} required rows={4} disabled={busy||uncertain}/></label>
      {error&&<p role="alert" className="bid-edit-message error">{error}</p>}
      <div className="accounting-review-actions"><button className="secondary-button" type="button" disabled={busy||uncertain||!dirty} onClick={()=>setForm(initial())}>Discard</button><button className="primary-button" type="submit" disabled={busy||uncertain||!dirty||!form.notes.trim()||(form.reviewState==='FOLLOW_UP'&&!form.followUpDate)}>{busy?'Saving…':'Save review'}</button></div>
    </form>}
  </section>;
}
function Details({row,canEdit,onClose,onSaved,onDirty,onBusy}){
  const [dirty,setDirty]=useState(false),[busy,setBusy]=useState(false);
  const handleDirty=useCallback(v=>{setDirty(v);onDirty(v);},[onDirty]);
  const handleBusy=useCallback(v=>{setBusy(v);onBusy(v);},[onBusy]);
  function close(){if(busy)return;if(!dirty||window.confirm('Discard unsaved Accounting review changes?')){handleDirty(false);onClose();}}
  const details=[['Job Number',row.jobNumber],['GC',row.gc],['Project type',row.jobType],['Purpose',row.purpose],['Street address',row.streetAddress],['City / State / ZIP',row.cityStateZip],['Anticipated start',row.anticipatedStartDate],['Estimated duration (months)',row.durationMonths],['Project completion date',row.completionDate],['JIS contract amount',row.operationalContractAmount],['Contract retention rate',row.retentionRate]];
  return <FloatingEditorShell eyebrow="ACCOUNTING / PROJECTS" title={val(row.jobName)} subtitle={row.jobNumber} backLabel="Back to Projects" onClose={close} saving={busy} scrollSurface className="accounting-project-drawer">
    <section className="panel accounting-project-section"><h3>Project information</h3><dl className="accounting-project-details">{details.map(([k,v])=><div key={k}><dt>{k}</dt><dd>{val(v)}</dd></div>)}</dl><p className="muted">Contract values above are from the existing JIS record, not confirmed Foundation balances.</p></section>
    <section className="panel accounting-project-section"><h3>Project Team</h3><dl className="accounting-project-details">{[['PM',row.pm],['APM',row.apm],['PE',row.pe],['Surveyor',row.surveyor],['Current Superintendent',row.superintendent],['Current Foreman',row.foreman]].map(([k,v])=><div key={k}><dt>{k}</dt><dd>{val(v)}</dd></div>)}</dl></section>
    <RetentionReview key={`${row.jobListId}:${row.reviewRevision}`} row={row} canEdit={canEdit&&!row.reviewIdentityChanged} onSaved={onSaved} onDirty={handleDirty} onBusy={handleBusy}/>
  </FloatingEditorShell>;
}
function ProjectStatusBanner({status}){
  return status.label==='—'?status.label:<span className={`project-status-pill ticket-status ${status.tone}`} title={status.label}>{status.label}</span>;
}

export default function AccountingProjects({projects,user,selected,setSelected,onDirty,onBusy}){
  const [tab,setTab]=useState('all'),[search,setSearch]=useState('');
  const [saved,setSaved]=useState(false);
  const rows=useMemo(()=>filteredProjects(projects.rows,tab,search),[projects.rows,tab,search]);
  const detail=projects.rows.find(row=>projectKey(row)===selected);
  const close=()=>{setSelected(null);onDirty(false);};
  useEffect(()=>{if(selected&&projects.loaded&&!projects.loading&&!detail){setSelected(null);onDirty(false);}},[selected,projects.loaded,projects.loading,detail,setSelected,onDirty]);
  if(!projects.enabled)return <ProjectNumbering enabled={user.numberingReviewEnabled===true}/>;
  return <div className="accounting-projects">
    <div className="page-heading"><div><h1>Projects</h1><p>Project information, Job Numbers and Accounting follow-up.</p></div><button className="secondary-button" type="button" onClick={()=>{setSaved(false);void projects.refresh();}} disabled={projects.loading||!!selected}>Refresh</button></div>
    {saved&&<p role="status" className="ticket-save-success">Accounting review saved.</p>}
    {projects.errors.map(e=><p role="alert" className="bid-edit-message error" key={e}>{e}</p>)}
    <div className="bid-log-filter-toolbar active-project-filter-toolbar accounting-project-filters"><div className="active-project-view-controls" role="group" aria-label="Project views">{tabs.map(([id,label])=><button type="button" key={id} className={`project-directory-completed-toggle${tab===id?' active':''}`} aria-pressed={tab===id} onClick={()=>setTab(id)}>{label}</button>)}</div><label className="accounting-project-search"><span>Search</span><input value={search} onChange={e=>setSearch(e.target.value)} placeholder="Job number, project, GC or PM"/></label></div>
    {!projects.review&&tab==='numbering'&&<p className="muted">Numbering review is limited to the authorized test project and account.</p>}
    <section className="panel bid-log-list-card"><div className="card-heading"><h2>Projects</h2><span>{projects.loading?'Loading…':`${rows.length} shown`}</span></div><div className="bid-log-table-wrap accounting-project-table-wrap"><table className="bid-log-table accounting-project-table"><thead><tr><th>Job #</th><th>Project</th><th>GC</th><th>PM</th><th>Status</th><th>Retention review</th></tr></thead><tbody>{rows.map(row=><tr className="bid-log-data-row accounting-project-row" key={projectKey(row)} tabIndex={0} aria-label={`View project ${val(row.jobNumber)} ${val(row.jobName)}`} onClick={()=>setSelected(projectKey(row))} onKeyDown={event=>{if(event.target===event.currentTarget&&(event.key==='Enter'||event.key===' ')){event.preventDefault();setSelected(projectKey(row));}}}>
      <td>{val(row.jobNumber)}</td><td><strong>{val(row.jobName)}</strong></td><td>{val(row.gc)}</td><td>{val(row.pm)}</td><td><ProjectStatusBanner status={projectStatus(row)}/></td><td><ProjectStatusBanner status={reviewStatus(row)}/></td></tr>)}</tbody></table></div>{!rows.length&&!projects.loading&&<p className="accounting-project-empty">{projects.errors.length?'Project information is incomplete.':'No matching projects.'}</p>}</section>
    {detail&&(detail.pending?<FloatingEditorShell eyebrow="ACCOUNTING / PROJECTS" title={val(detail.jobName)} backLabel="Back to Projects" onClose={close} scrollSurface><ProjectNumbering enabled={projects.review}/></FloatingEditorShell>:<Details key={projectKey(detail)} row={detail} canEdit={user.projectFollowupWritesEnabled===true} onClose={close} onSaved={()=>{close();setSaved(true);void projects.refresh();}} onDirty={onDirty} onBusy={onBusy}/>)}
  </div>;
}
