import useStickyTableHeader from '../useStickyTableHeader.js';
import {useCallback,useEffect,useMemo,useRef,useState} from 'react';
import {AccountingReport,ReportSection,ReportFields,ReportLedger,reportMoney,reportDate} from './AccountingReport.jsx';
import {contractStatuses,contractScope,contractCounts,visibleContracts,statusTone,show,flag,money,capturedLabel} from './accountingContracts.mjs';
import './AccountingContracts.css';
import {PdfFiles} from '../PdfFiles.jsx';
import ClientContractEdit from './ClientContractEdit.jsx';
import SupplierContractReview from './SupplierContractReview.jsx';
import ContractDocuments from './ContractDocuments.jsx';
import {canEditClient} from './clientContractEdit.mjs';
import {canReview} from './contractReview.mjs';
import {nativeSupplier} from './contractDocuments.mjs';
import {contractOriginDetails} from './contractOrigin.mjs';

const milestones=[['contractStartDate','Contract start date'],['contractReceived','Contract received'],['contractReviewedByPM','Reviewed by PM'],['contractReviewedByContracts','Reviewed by Contracts'],['contractReviewedByLeadership','Reviewed by leadership'],['contractReturnedToClient','Returned to client'],['editedContractReturnedToRiggs','Edited contract returned to Riggs'],['editedContractReturnedToClient','Edited contract returned to client'],['contractExecuted','Executed date']];
const tiles=[['all','All contracts','neutral'],['pending','All pending','warning'],...contractStatuses];
function Status({value}){return <span className={`contracts-status tone-${statusTone(value)}`}>{show(value)}</span>;}
function ContractDetail({row,onClose,verifiedFiles=[],actorEid,documentsEnabled,activity,onActivity,onSaved,onReload}){
  const client=row.contractSide==='CLIENT';
  return <AccountingReport eyebrow="ACCOUNTING / CONTRACTS" title={row.jobName||row.jobNumber||'Contract'} saving={activity?.busy===true} subtitle={`${row.jobNumber??'Awaiting Job Number'} · ${client?'Client contract':show(row.supplier)}`} backLabel="Back to Contracts" onClose={onClose} className="accounting-contract-drawer">
    {row.identityChanged&&<p className="bid-edit-message error" role="alert">Project identity needs review.</p>}
    <ReportSection kicker="AGREEMENT" title={client?'Client contract':'Supplier contract'} action={<Status value={row.contractStatus}/>}>
      <ReportFields items={[["General contractor",row.gc],["Contract type",client?'Client':row.supplierType],...(client?[]:[['Supplier',row.supplier]]),...contractOriginDetails(row),['Retention',row.retention],['COI',flag(row.coi)],...(client?[['Budget',flag(row.budget)]]:[])]}/>
    </ReportSection>
    <ReportSection kicker="CONTRACT VALUES" title="Agreement amounts">
      <ReportLedger items={[["Accounting contract",reportMoney(row.contractAmount),"Recorded agreement"],["JIS project amount",reportMoney(row.jisContractAmount),"Project information sheet"],...(row.supplierCategory?[["JIS supplier amount",reportMoney(row.sourceJisAmount),row.needsAccountingReview?"Accounting review needed":null]]:[]),...(client?[["Foundation original",reportMoney(row.foundationOriginalAmount)],["Foundation revised",reportMoney(row.foundationRevisedAmount)]]:[])]}/>
    </ReportSection>
    <ReportSection kicker="PROJECT TEAM" title="Riggs team"><ReportFields items={[["PM",row.pm],["APM",row.apm],["PE",row.pe]]}/></ReportSection>
    <ReportSection kicker="CONTRACT DATES" title="Milestones"><ReportFields items={milestones.map(([k,label])=>[label,reportDate(row[k])])}/></ReportSection>
    <ReportSection kicker="DOCUMENTS" title="Contract files">{documentsEnabled&&nativeSupplier(row)?<ContractDocuments key={row.contractId+'-'+row.revision} row={row} onReload={onReload} busy={activity?.busy}/>:<PdfFiles files={verifiedFiles} emptyMessage={row.hasLegacyAttachments?'Legacy attachments recorded. Verified Dropbox file links will appear here after migration.':'No verified attachments available.'}/>}</ReportSection>
    {canEditClient(row)&&<ClientContractEdit key={row.contractId+'-'+row.revision} row={row} actorEid={actorEid} onActivity={onActivity} onReload={onReload} onSaved={onSaved}/>}
    {canReview(row)&&<SupplierContractReview key={row.contractId+'-'+row.revision} row={row} actorEid={actorEid} onActivity={onActivity} onReload={onReload} onSaved={onSaved}/>}
    {!row.awardClient&&!row.setupId&&<p className="accounting-report-note">Imported agreement · read only · {capturedLabel([row])}</p>}
  </AccountingReport>;
}
export function useAccountingContracts(user,active){
  const enabled=active&&user?.contractsEnabled===true;
  const eid=user?.eid;
  const [state,setState]=useState({items:[],loading:true,error:''});
  const [reload,setReload]=useState(0);
  const refresh=useCallback(()=>setReload(v=>v+1),[]);
  useEffect(()=>{if(!enabled){setState({items:[],loading:true,error:''});return;}const ctrl=new AbortController();setState({items:[],loading:true,error:''});
    fetch('/api/accounting/contracts',{signal:ctrl.signal,credentials:'same-origin',cache:'no-store',headers:{Accept:'application/json'}})
      .then(r=>{if(!r.ok)throw Error(r.status===401?'Sign in again to continue.':r.status===403?'You do not have Accounting Contracts access.':'Contract baseline unavailable. Check the data connection and retry.');return r.json();})
      .then(d=>{if(d.authority!=='LEGACY_SNAPSHOT'||!Array.isArray(d.items))throw Error('Unexpected contract response.');if(!ctrl.signal.aborted)setState({items:d.items,loading:false,error:''});})
      .catch(error=>{if(!ctrl.signal.aborted)setState({items:[],loading:false,error:['Sign in again to continue.','You do not have Accounting Contracts access.','Contract baseline unavailable. Check the data connection and retry.','Unexpected contract response.'].includes(error?.message)?error.message:'Contract baseline unavailable. Check the data connection and retry.'});});return()=>ctrl.abort();},[enabled,eid,reload]);
  return {...state,refresh};
}
export default function AccountingContracts({contracts:state,user,activity,onActivity,target,refreshAttention}){
  const tableHeaderRef = useStickyTableHeader('accounting');
  const [search,setSearch]=useState(''),[side,setSide]=useState('all'),[status,setStatus]=useState('pending'),[order,setOrder]=useState('project'),[selected,setSelected]=useState(target?.id??null);
  const [fromBell,setFromBell]=useState(Boolean(target));
  const lastFocus=useRef(null);
  // Preserve the same contract selection across a confirmed save/reload and number assignment.
  useEffect(()=>{if(!state.loading&&!state.error&&selected!==null&&!state.items.some(r=>r.contractId===selected))setSelected(null);},[state.loading,state.error,state.items,selected]);
  const scope=useMemo(()=>contractScope(state.items,side,search),[state.items,side,search]);
  const counts=useMemo(()=>contractCounts(scope),[scope]);
  const rows=useMemo(()=>visibleContracts(scope,status,order),[scope,status,order]);
  const row=state.items.find(r=>r.contractId===selected&&(!fromBell||(nativeSupplier(r)&&r.revision>=target.revision)));
  const unavailable=state.loading||!!state.error;
  function reset(){setSearch('');setSide('all');setStatus('all');setOrder('project');}
  function close(){if(activity?.busy||activity?.dirty&&!window.confirm('Discard unsaved Accounting contract changes?'))return;setSelected(null);requestAnimationFrame(()=>lastFocus.current?.focus());}
  const reload=()=>state.refresh();
  const saved=()=>{state.refresh();void refreshAttention?.();};
  return <div className="contracts-base">
    <div className="page-heading bid-log-workspace-heading"><div><div className="eyebrow">ACCOUNTING</div><h1>Contracts</h1><p>Client agreements, supplier contracts and outstanding reviews.</p></div></div>
    <section className="contracts-overview" aria-label="Filter contracts by status">
      {tiles.map(([id,label,tone])=><button type="button" className={`ticket-overview-card contracts-tile tone-${tone}${status===id?' selected':''}`} key={id} aria-pressed={status===id} disabled={unavailable} onClick={()=>setStatus(current=>current===id?'all':id)}><span>{label}</span><strong>{unavailable?'—':counts[id]}</strong></button>)}
    </section>
    <section className="panel bid-log-list-card contracts-list">
      <div className="card-heading contracts-list-heading"><div><h2>Contract register</h2><p className="muted">{unavailable?'':`${rows.length} shown · ${state.items.length} total contracts`}</p></div><span className="contracts-snapshot">{unavailable?'':`SQL snapshot · ${capturedLabel(state.items)}`}</span></div>
      <div className="bid-log-filter-grid contracts-controls">
        <label className="filter-field"><span>Search</span><input type="search" value={search} onChange={e=>setSearch(e.target.value)} placeholder="Job number, project, supplier, GC or PM"/></label>
        <label className="filter-field"><span>Contract type</span><select value={side} onChange={e=>setSide(e.target.value)}><option value="all">All types</option><option value="CLIENT">Client contracts</option><option value="SUPPLIER">Supplier contracts</option></select></label>
        <label className="filter-field"><span>Status</span><select value={status} onChange={e=>setStatus(e.target.value)}><option value="all">All statuses</option><option value="pending">All pending</option>{contractStatuses.map(([id])=><option key={id} value={id}>{id}</option>)}</select></label>
        <label className="filter-field"><span>Sort by</span><select value={order} onChange={e=>setOrder(e.target.value)}><option value="project">Job number (newest first)</option><option value="supplier">Company / supplier</option><option value="status">Status</option></select></label>
        <button className="secondary-button" type="button" onClick={reset}>Reset filters</button>
      </div>
      {state.error?<div className="contracts-message" role="alert"><strong>Unable to load Contracts</strong><p>{state.error}</p><button type="button" className="secondary-button" onClick={state.refresh}>Retry</button></div>:state.loading?<div className="contracts-message" role="status">Loading contracts…</div>:rows.length===0?<div className="contracts-message" role="status">No contracts match the current filters. <button type="button" className="secondary-button" onClick={reset}>Show all</button></div>:
      <div className="bid-log-table-wrap" ref={tableHeaderRef}><table className="bid-log-table active-project-table contracts-table"><thead><tr><th>Job #</th><th>Project</th><th>Type</th><th>Company / supplier</th><th>Status</th><th className="numeric">Agreement</th><th>COI</th><th>PM</th></tr></thead><tbody>{rows.map(r=><tr key={r.contractId} className="bid-log-data-row active-project-data-row" tabIndex={0} aria-label={`Open ${show(r.jobNumber)} ${r.contractSide==='CLIENT'?'client contract':r.supplier||'supplier contract'}`} onClick={e=>{lastFocus.current=e.currentTarget;setFromBell(false);setSelected(r.contractId);}} onKeyDown={e=>{if(e.target===e.currentTarget&&(e.key==='Enter'||e.key===' ')){e.preventDefault();lastFocus.current=e.currentTarget;setFromBell(false);setSelected(r.contractId);}}}><td className="active-project-job-cell"><strong>{r.jobNumber??'Awaiting Job Number'}</strong></td><td className="active-project-name-cell"><strong>{show(r.jobName)}</strong>{r.identityChanged&&<span className="contracts-subline">Identity needs review</span>}</td><td>{r.contractSide==='CLIENT'?'Client':show(r.supplierType)}</td><td>{show(r.contractSide==='CLIENT'?r.gc:r.supplier)}</td><td><Status value={r.contractStatus}/>{r.needsAccountingReview===true&&<span className="contracts-subline">JIS review needed</span>}</td><td className="numeric">{money(r.contractAmount)}</td><td>{flag(r.coi)}</td><td>{show(r.pm)}</td></tr>)}</tbody></table></div>}
      <footer className="contracts-footer muted">{state.items.some(r=>r.awardClient||r.setupId)?"SQL-backed agreements. Imported legacy contracts remain read only.":"Imported SharePoint baseline · Read only. Refresh reads SQL, not SharePoint."}</footer>
    </section>
    {row&&<ContractDetail row={row} onClose={close} actorEid={user?.eid} documentsEnabled={user?.contractDocumentsEnabled===true} activity={activity} onActivity={onActivity} onSaved={saved} onReload={reload}/>}
  </div>;
}
