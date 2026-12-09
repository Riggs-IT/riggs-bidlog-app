import {ReportSection,ReportFields,reportMoney,reportDate} from './AccountingReport.jsx';
import {formatProjectQuantity} from './projectNumberingReview.mjs';
import {summaryMatches,folderLink,projectMailLink,contractType} from './numberingSummary.mjs';

function LinkedValue({value,href,external=false}){
  if(!href)return value||'—';
  return <a href={href} {...(external?{target:'_blank',rel:'noopener noreferrer'}:{})}>{value}</a>;
}
export function NumberingProjectSummary({row,summary,summaryError,summaryLoading}){
  const current=summaryMatches(row,summary)?summary:null;
  const data=current||{};
  return <>
    <ReportSection kicker="PROJECT" title="Project information">
      {summaryLoading?<p className="accounting-report-note" role="status">Loading project details…</p>:!current?<p className="accounting-report-note" role="status">{summaryError||'Current project details are unavailable. Refresh to check the latest information.'}</p>:<ReportFields items={[["Project name",data.jobName],["Project type",data.jobType],["Purpose",data.purpose],["Location",data.streetAddress,data.cityStateZip],["Anticipated start",reportDate(data.anticipatedStartDate)],["Estimated duration",data.durationMonths==null?null:`${data.durationMonths} months`]]}/>}
    </ReportSection>
    <ReportSection kicker="AGREEMENT & QUANTITIES" title="Contract and project metrics">
      <ReportFields items={[["JIS contract amount",reportMoney(data.operationalContractAmount)],["Contract type",contractType(data.contractFlag)],["Retention",data.retention],["Square footage (SF)",formatProjectQuantity(row.currentSF)],["Concrete volume (CY)",formatProjectQuantity(row.currentCY)],["Panels",formatProjectQuantity(row.currentPanels)]]}/>
      <p className="accounting-report-note">JIS contract amount is not a confirmed Foundation balance.</p>
    </ReportSection>
  </>;
}
export function NumberingProjectContacts({row,summary}){
  if(!summaryMatches(row,summary))return null;
  const data=summary;
  const href=folderLink(data.verifiedFolderPath,data.folderName);
  return <>
    <ReportSection kicker="PROJECT SERVICES" title="Folder and email"><ReportFields items={[["Dropbox folder",<LinkedValue value={data.folderName} href={href} external/>,data.folderName&&!href?'Direct link not verified':null],["Project email",<LinkedValue value={data.projectEmail} href={projectMailLink(data.projectEmail)}/>]]}/></ReportSection>
    <ReportSection kicker="OPERATIONS" title="Riggs team"><ReportFields items={[["PM",data.pm],["APM",data.apm],["PE",data.pe],["Surveyor",data.surveyor],["Superintendent",data.superintendent],["Foreman",data.foreman]]}/></ReportSection>
    <ReportSection kicker="GENERAL CONTRACTOR" title="GC information"><ReportFields items={[["Company",data.gc],["Address",data.gcStreetAddress,data.gcCityStateZip],["Office email",data.gcEmail],["GC project manager",data.gcPmName],["PM email",data.gcPmEmail],["PM mobile",data.gcPmMobile],["GC superintendent",data.gcSuperName],["Superintendent email",data.gcSuperEmail],["Superintendent mobile",data.gcSuperMobile]]}/></ReportSection>
  </>;
}
