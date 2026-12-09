import {formatArizonaTimestamp,parseUtcInstant} from '../dateDisplay.mjs';
// Exact imported ContractStatus vocabulary; no inferred approval state.
export const contractStatuses = [
  ['Pending Contract from GC','Pending contract from GC','warning'],
  ['Pending PM Review','Pending PM review','review'],
  ['Pending Contracts Review','Pending Contracts review','review'],
  ['Pending Client Review','Pending client review','warning'],
  ['Pending Riggs Signature','Pending Riggs signature','warning'],
  ['Signed by Riggs/ Sent to GC','Signed / sent to GC','neutral'],
  ['Contract Executed','Executed','positive'],
  ['No Contract Required','No contract required','neutral'],
  ['VOID','Void','negative'],
];
const closed = new Set(['Contract Executed','No Contract Required','VOID']);
export const isPendingContract = row => !closed.has(row.contractStatus) || row.needsAccountingReview === true;
export const statusTone = status => contractStatuses.find(([id])=>id===status)?.[2] || 'neutral';
export function contractScope(items,side,search){
  const query=search.trim().toLowerCase();
  return items.filter(row=>(side==='all'||row.contractSide===side) && (!query ||
    [row.jobNumber,row.jobName,row.gc,row.pm,row.apm,row.pe,row.supplier,row.supplierType,row.contractStatus].some(value=>String(value??'').toLowerCase().includes(query))));
}
export function contractCounts(items){
  const counts={all:items.length,pending:0,...Object.fromEntries(contractStatuses.map(([id])=>[id,0]))};
  for(const row of items){if(isPendingContract(row)) counts.pending++;if(Object.hasOwn(counts,row.contractStatus)) counts[row.contractStatus]++;}
  return counts;
}
export function visibleContracts(items,status,order='project'){
  const rows=items.filter(row=>status==='all'||(status==='pending'?isPendingContract(row):row.contractStatus===status));
  const text=(a,b)=>String(a??'').localeCompare(String(b??''),undefined,{numeric:true,sensitivity:'base'});
  return rows.sort((a,b)=>{
    if(order==='supplier'){
      const cmp=text(a.contractSide==='CLIENT'?a.gc:a.supplier,b.contractSide==='CLIENT'?b.gc:b.supplier);
      if(cmp)return cmp;
    }else if(order==='status'){
      const cmp=contractStatuses.findIndex(([id])=>id===a.contractStatus)-contractStatuses.findIndex(([id])=>id===b.contractStatus);
      if(cmp)return cmp;
    }
    return text(b.jobNumber,a.jobNumber)||text(a.jobName,b.jobName)||text(a.contractSide,b.contractSide)||text(a.supplier,b.supplier)||a.contractId-b.contractId;
  });
}
export const show = value => value===null||value===undefined||value===''?'—':String(value);
export const flag = value => value===true?'Yes':value===false?'No':'Not recorded';
// Do not coerce the SQL decimal string to a JS float.
export function money(value){
  if(value===null||value===undefined||value==='')return '—';
  const match=/^(-?)(\d+)(?:\.(\d+))?$/.exec(String(value).trim().replace(/[$,]/g,''));
  if(!match)return String(value);
  const fraction=(match[3]??'').replace(/0+$/,'').padEnd(2,'0');
  return `${match[1]}$${match[2].replace(/\B(?=(\d{3})+(?!\d))/g,',')}.${fraction}`;
}
export function capturedLabel(items){
  const latest=items.filter(row=>!row.awardClient&&!row.setupId).reduce((best,row)=>{
    const date=parseUtcInstant(row.capturedAtUtc);
    return date && (!best || date>best.date) ? {date,raw:row.capturedAtUtc} : best;
  },null);
  return latest ? formatArizonaTimestamp(latest.raw) : 'Not recorded';
}
