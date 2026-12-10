import useStickyTableHeader from '../useStickyTableHeader.js';
import useTeamBadgeDirectory from '../useTeamBadgeDirectory.js';
import {teamIdentityMap} from '../teamBadgeIdentity.js';
import {formatArizonaTimestamp} from '../dateDisplay.mjs';
import {useCallback,useEffect,useMemo,useRef,useState} from 'react';
import {AccountingReport,ReportSection,ReportFields,ReportLedger,reportMoney,reportDate} from './AccountingReport.jsx';
import ProjectNumbering from './ProjectNumbering.jsx';
import {ProjectTeamBadges} from '../BillingDisplay.jsx';
import {money} from './accountingContracts.mjs';
import {projectKey,numberedRows,pendingProject,attentionItems,filteredProjects,reviewLabel,projectStatus,reviewStatus,projectFacetRows,projectFacetOptions,projectCounts} from './accountingProjects.mjs';
import './AccountingProjects.css';

const tabs=[['current','Current projects','Not marked completed'],['numbering','Awaiting Job Number','Authorized pilot review'],['active','Active','Numbered and in progress'],['completed','Completed','Completed projects'],['all','All Projects','Full directory']];
const filterFields=[['pm','PM','All PMs'],['jobType','Project Type','All Types'],['purpose','Purpose','All Purposes'],['pe','PE','All PEs'],['superintendent','Superintendent','All Superintendents'],['gc','General Contractor','All General Contractors']];
const val=x=>x===null||x===undefined||x===''?'—':String(x);
async function get(path,signal){
  const response=await fetch(path,{signal,credentials:'same-origin',cache:'no-store',headers:{Accept:'application/json'}});
  if(!response.ok)throw new Error(response.status===401?'Sign in again to continue.':response.status===403?'Accounting project access denied.':`Project service unavailable (HTTP ${response.status}).`);
  return response.json();
}
// One Accounting-authorized directory read shared by the page and bell.
// No financial/Bid entitlement, provider writes or background polling.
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
    if(a.status==='rejected')errors.push(`Projects could not be loaded. ${a.reason?.message||'Check the Accounting data connection.'}`);
    if(b.status==='rejected')errors.push(`Projects awaiting a Job Number could not be checked. ${b.reason?.message||''}`);
    if(b.status==='fulfilled'&&b.value)rows.unshift(b.value);
    setState({rows,loading:false,errors,loaded:true});
  },[enabled,review,user?.eid]);
  useEffect(()=>{void refresh();return()=>request.current?.abort();},[refresh]);
  return {...state,enabled,review,refresh,attention:attentionItems(state.rows)};
}

export function AccountingNotificationBell({projects,contracts,disabled,onSelect,onSelectContract}){
  const [open,setOpen]=useState(false), ref=useRef(null);
  useEffect(()=>{
    if(!open)return;
    const close=e=>{if(e.type==='keydown'?e.key==='Escape':!ref.current?.contains(e.target))setOpen(false);};
    document.addEventListener('pointerdown',close);document.addEventListener('keydown',close);
    return()=>{document.removeEventListener('pointerdown',close);document.removeEventListener('keydown',close);};
  },[open]);
  if(!projects.enabled && !contracts?.enabled)return null;
  const contractRows = contracts?.enabled ? contracts.items : [];
  const count = projects.attention.length + contractRows.length;
  const loading = projects.loading || (contracts?.enabled && contracts.loading);
  const refresh = () => { if (projects.enabled) void projects.refresh(); if (contracts?.enabled) void contracts.refresh(); };
  return <div className="notification-center" ref={ref}>
    <button className={'notification-button'+(count?' has-attention':'')} type="button" title="Notifications" aria-label={`${count} known Accounting notifications`} aria-expanded={open} disabled={disabled} onClick={()=>{setOpen(!open);if(!open)refresh();}}>
      <svg aria-hidden="true" viewBox="0 0 24 24"><path d="M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9M10 21h4"/></svg>
      {count>0&&<span className="notification-count">{count>99?'99+':count}</span>}
    </button>
    {open&&<div className="notification-panel"><div className="notification-panel-header"><div><span>NOTIFICATIONS</span><strong>{loading?'Checking…':`${count} need attention`}</strong></div><button className="secondary-button" type="button" disabled={loading} onClick={refresh}>Refresh</button></div>
      {projects.errors.length>0&&<p className="notification-message error">Some project checks are unavailable.</p>}
      {contracts?.enabled && contracts.error && <p className="notification-message error">{contracts.error}</p>}
      {!projects.review&&<p className="notification-message">Job Number review is not available to this account.</p>}
      <div className="notification-list">{projects.attention.map(item=><div className="notification-item" key={item.key}><button type="button" className="accounting-attention-link" disabled={disabled} onClick={()=>{setOpen(false);onSelect(item.key);}}><strong>{val(item.jobNumber)} · {val(item.jobName)}</strong><span>{item.reason}</span></button></div>)}
        {contractRows.map(item=><div className="notification-item" key={'contract-'+item.contractId}>
          <button type="button" className="accounting-attention-link" disabled={disabled} onClick={()=>{setOpen(false);onSelectContract(item);}}>
            <strong>{item.jobNumber ?? 'Awaiting Job Number'} · {item.jobName || item.supplier}</strong>
            <span>{item.supplier} · Supplier contract needs review</span>
          </button></div>)}</div>
      {!loading&&!count&&!projects.errors.length&&!contracts?.error&&<div className="notification-empty">No known items need attention.</div>}
    </div>}
  </div>;
}

function Details({row,onClose}){
  return <AccountingReport eyebrow="ACCOUNTING / PROJECTS" title={val(row.jobName)} subtitle={`Job ${row.jobNumber} · View only`} backLabel="Back to Projects" onClose={onClose} className="accounting-project-drawer">
    <ReportSection kicker="PROJECT" title="Project overview" action={<ProjectStatusBanner status={projectStatus(row)}/>}><ReportFields items={[["General contractor",row.gc],["Project type",row.jobType],["Purpose",row.purpose],["Location",row.streetAddress,row.cityStateZip],["Anticipated start",reportDate(row.anticipatedStartDate)],["Estimated duration",row.durationMonths==null?null:`${row.durationMonths} months`],...(row.completed?[['Completion date',reportDate(row.completionDate)]]:[])]}/></ReportSection>
    <ReportSection kicker="AGREEMENT" title="Contract information"><ReportLedger items={[["JIS contract amount",reportMoney(row.operationalContractAmount),"Project information sheet · not a confirmed Foundation balance"],["Contract retention rate",row.retentionRate]]}/></ReportSection>
    <ReportSection kicker="STAFFING" title="Project team"><ReportFields items={[["PM",row.pm],["APM",row.apm],["PE",row.pe],["Surveyor",row.surveyor],["Current superintendent",row.superintendent],["Current foreman",row.foreman]]}/></ReportSection>
    <ReportSection kicker="ACCOUNTING FOLLOW-UP" title="Retention review"><ReportFields items={[["Review status",reviewLabel(row)],["Follow-up date",reportDate(row.followUpDate)],["Last saved",formatArizonaTimestamp(row.reviewedAtUTC)]]}/>{row.reviewNotes&&<p className="accounting-report-note">{row.reviewNotes}</p>}<p className="accounting-report-note">Reviewed does not mean retention was received or paid.</p></ReportSection>
  </AccountingReport>;
}
function ProjectStatusBanner({status}){
  return status.label==='—'?status.label:<span className={`project-status-pill ticket-status ${status.tone}`} title={status.label}>{status.label}</span>;
}

function ProjectTileIcon({type}){
  return <svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">{type==='numbering'?<path d="M9 3 6 21M18 3l-3 18M3 9h18M2 15h18"/>:type==='completed'?<path d="m5 12 4 4L19 6"/>:type==='active'?<path d="M3 12h4l3-7 4 14 3-7h4"/>:<path d="M3 7h7l2 2h9v11H3zM3 7V4h7l2 3h7"/>}</svg>;
}
export default function AccountingProjects({projects,user,selected,setSelected,onDirty,onBusy}){
  const tableHeaderRef = useStickyTableHeader('accounting');
  const [tab,setTab]=useState('current'),[search,setSearch]=useState(''),[facets,setFacets]=useState({}),[numberingBusy,setNumberingBusy]=useState(false);
  const handleNumberingBusy=useCallback(v=>{setNumberingBusy(v);onBusy(v);},[onBusy]);
  const teamBadgeDirectory=useTeamBadgeDirectory(user?.eid,projects.enabled,'accounting');
  const teamIdentityByName=useMemo(()=>teamIdentityMap(teamBadgeDirectory),[teamBadgeDirectory]);
  const scope=useMemo(()=>projectFacetRows(projects.rows,search,facets),[projects.rows,search,facets]);
  const rows=useMemo(()=>filteredProjects(scope,tab,''),[scope,tab]);
  const counts=useMemo(()=>projectCounts(scope),[scope]);
  const options=useMemo(()=>Object.fromEntries(filterFields.map(([key])=>[key,projectFacetOptions(projects.rows,key)])),[projects.rows]);
  const detail=projects.rows.find(row=>projectKey(row)===selected);
  const lastFocus=useRef(null);
  const close=()=>{if(numberingBusy)return;setSelected(null);onDirty(false);onBusy(false);requestAnimationFrame(()=>lastFocus.current?.focus());};
  const clear=()=>{setTab('current');setSearch('');setFacets({});};
  useEffect(()=>{if(selected&&projects.loaded&&!projects.loading&&!detail){setSelected(null);onDirty(false);onBusy(false);}},[selected,projects.loaded,projects.loading,detail,setSelected,onDirty,onBusy]);
  if(!projects.enabled)return <section className="panel accounting-project-section"><h2>Projects unavailable</h2><p>Accounting project access is unavailable for this session.</p></section>;
  const complete=projects.loaded&&!projects.loading&&!projects.errors.length;
  return <div className="accounting-projects active-projects-workspace">
    <div className="page-heading bid-log-workspace-heading"><div><div className="eyebrow">ACCOUNTING</div><h1>Projects</h1><p>Project directory and Job Number review. Project information is view only.</p></div></div>
    {projects.errors.map(e=><p role="alert" className="bid-edit-message error" key={e}>{e}</p>)}
    <section className="bid-log-summary-grid active-project-summary-grid accounting-project-summary" aria-label="Project status filters">{tabs.map(([id,label,hint])=><button key={id} type="button" className={`bid-log-summary-card${tab===id?' active':''}`} aria-pressed={tab===id} onClick={()=>setTab(id)}><span className="bid-log-summary-icon"><ProjectTileIcon type={id}/></span><span className="bid-log-summary-label">{label}</span><strong>{complete&&(id!=='numbering'||projects.review)?counts[id]:'—'}</strong><small>{hint}</small></button>)}</section>
    <section className="panel bid-log-workspace-filters"><div className="bid-log-filter-toolbar active-project-filter-toolbar"><div className="active-project-view-controls" role="group" aria-label="Project views">
      <button type="button" className={`project-directory-completed-toggle${tab==='completed'?' active':''}`} aria-pressed={tab==='completed'} onClick={()=>setTab(tab==='completed'?'current':'completed')}><span className="project-directory-completed-dot" aria-hidden="true"/>Completed</button>
      <button type="button" className={`project-directory-completed-toggle project-setup-view-toggle${tab==='numbering'?' active':''}`} aria-pressed={tab==='numbering'} onClick={()=>setTab(tab==='numbering'?'current':'numbering')}><span className="project-directory-completed-dot" aria-hidden="true"/>Awaiting Job Number</button>
      </div><div className="active-project-filter-actions"><button type="button" className="secondary-button" onClick={clear}>Clear Filters</button></div></div>
      <div className="bid-log-filter-grid active-project-filter-grid accounting-project-filter-grid"><label className="filter-field"><span>Search Project / GC / Team</span><input type="search" value={search} onChange={e=>setSearch(e.target.value)} placeholder="Job #, project, GC, team, location…"/></label>{filterFields.map(([key,label,all])=><label key={key} className="filter-field"><span>{label}</span><select value={facets[key]??''} onChange={e=>setFacets(old=>({...old,[key]:e.target.value}))}><option value="">{all}</option>{options[key].map(v=><option key={v} value={v}>{v}</option>)}</select></label>)}</div>
      <div className="active-project-filter-note bid-log-read-only-note">Click any row to view project information. Use Job Number review for the authorized unnumbered pilot. Broader unnumbered visibility and live assignment are not released yet.</div>
    </section>
    {!projects.review&&tab==='numbering'&&<p className="muted">Job Number review is not available to this account. The current validator is limited to the authorized pilot.</p>}
    <section className="panel bid-log-list-card active-project-list-card"><div className="bid-log-list-heading"><div><span className="section-kicker">PROJECT LIST</span><h2>Projects</h2></div><span className="bid-log-read-only-note">{projects.loading?'Loading…':projects.errors.length&&!rows.length?'Unavailable':`${rows.length} shown`}</span></div>
      <div className="bid-log-table-wrap active-project-table-wrap" ref={tableHeaderRef}><table className="bid-log-table active-project-table accounting-project-table"><thead><tr><th>Job #</th><th>Project</th><th>GC</th><th>Team</th><th>Type</th><th>Purpose</th><th>Anticipated start</th><th>Duration (mo.)</th><th className="numeric">JIS contract</th><th>Retention review</th></tr></thead><tbody>{!projects.loading&&rows.map(row=><tr className="bid-log-data-row accounting-project-row active-project-data-row" key={projectKey(row)} tabIndex={0} aria-label={`View project ${val(row.jobNumber)} ${val(row.jobName)}`} onClick={event=>{lastFocus.current=event.currentTarget;setSelected(projectKey(row));}} onKeyDown={event=>{if(event.target===event.currentTarget&&(event.key==='Enter'||event.key===' ')){event.preventDefault();lastFocus.current=event.currentTarget;setSelected(projectKey(row));}}}>
        <td className="active-project-job-cell"><strong>{row.pending&&!row.jobNumber?'Pending':val(row.jobNumber)}</strong></td><td className="active-project-name-cell"><div className="active-project-name-line"><strong className="project-title-ellipsis" title={val(row.jobName)}>{val(row.jobName)}</strong><ProjectStatusBanner status={projectStatus(row)}/></div><span>{[row.streetAddress,row.cityStateZip].filter(Boolean).join(' · ')||(row.pending?'Job Number review':row.completed&&row.completionDate?`Completed ${reportDate(row.completionDate)}`:'Location not recorded')}</span></td><td className="active-project-gc-cell">{row.gc?<span className="gc-chip" title={row.gc}>{row.gc}</span>:'—'}</td><td className="active-project-team-cell project-team-badge-column"><ProjectTeamBadges compact teamIdentityByName={teamIdentityByName} pm={row.pm} apm={row.apm} pe={row.pe} superintendent={row.superintendent}/></td><td>{val(row.jobType)}</td><td>{val(row.purpose)}</td><td className="active-project-date-cell">{reportDate(row.anticipatedStartDate)}</td><td>{val(row.durationMonths)}</td><td className="numeric">{money(row.operationalContractAmount)}</td><td><ProjectStatusBanner status={reviewStatus(row)}/></td></tr>)}</tbody></table></div>{!rows.length&&!projects.loading&&<p className="accounting-project-empty">{projects.errors.length?'Project information is incomplete.':'No matching projects.'}</p>}</section>
    {detail&&(detail.pending?<ProjectNumbering title={val(detail.jobName)} onClose={close} enabled={projects.review} assignmentEnabled={user.numberingAssignmentEnabled===true} onBusy={handleNumberingBusy}/>:<Details key={projectKey(detail)} row={detail} onClose={close}/>)}
  </div>;
}
