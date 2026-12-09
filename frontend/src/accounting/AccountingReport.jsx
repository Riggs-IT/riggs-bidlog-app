import FloatingEditorShell from '../FloatingEditorShell.jsx';
import {show,money} from './accountingContracts.mjs';
import './AccountingReport.css';

// Use the same FloatingEditorShell and master-record size as ActiveProjectEditDrawer.
// Completed Billings supplies the read-only context and ledger typography.
export function AccountingReport({children,className='',...props}){
  return <FloatingEditorShell {...props} scrollSurface className={`bid-log-edit-drawer ${className}`} bodyClassName="completed-closeout-report accounting-report-body">{children}</FloatingEditorShell>;
}
export function ReportSection({kicker,title,action,children}){
  return <section className="completed-closeout-section"><div className="completed-section-heading"><div>{kicker&&<span className="section-kicker">{kicker}</span>}<h3>{title}</h3></div>{action}</div>{children}</section>;
}
export function ReportFields({items}){
  return <div className="completed-closeout-context accounting-report-fields">{items.map(([label,value,note])=><div key={label}><span>{label}</span><strong>{typeof value==='object'&&value!==null?value:show(value)}</strong>{note&&<small>{note}</small>}</div>)}</div>;
}
export function ReportLedger({items}){
  return <div className="completed-closeout-contract-ledger">{items.map(([label,value,note])=><div className="completed-detail-value" key={label}><span>{label}</span><strong>{show(value)}</strong>{note&&<small>{note}</small>}</div>)}</div>;
}
export const reportMoney=value=>money(value).replace(/\.00$/,'');
export {formatBusinessDate as reportDate} from '../dateDisplay.mjs';
