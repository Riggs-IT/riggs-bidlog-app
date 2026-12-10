import ProjectContractType from './ProjectContractType.jsx';
import ProjectSubmittals from './ProjectSubmittals.jsx';
import ProjectBuildingRows from './ProjectBuildingRows.jsx';
import MoneyInput from './MoneyInput.jsx';
import {displayMoneyValue} from './moneyInput.js';
import ProjectSetupIdentityPicker from './ProjectSetupIdentityPicker.jsx';
import {ReadField} from './ActiveProjectCognitoSections.jsx';
import {projectFieldAffix,recordedProjectValue,canCancelEmptyBuildingDraft} from './projectEditorLayout.mjs';
import {quantityWholeDisplay} from './projectMetricsEditor.mjs';

function fileLabel(item){
  return `${item?.name||'Attached file'}${Number.isFinite(item?.size)?` · ${item.size.toLocaleString()} B`:''}`;
}
function valueText(field,value){
  if(value===null||value===undefined||value==='')return '—';
  const affix=projectFieldAffix(field);
  if(affix==='$'){const number=Number(value);return Number.isFinite(number)?`$${displayMoneyValue(value,false,null)}`:String(value);}
  if(affix==='%')return `${String(value).trim().replace(/%$/,'').trim()}%`;
  if(field.kind==='integer'&&field.lane==='metrics')return displayMoneyValue(quantityWholeDisplay(value),false,0)||'—';
  if(field.key==='contractFlag')return value===true?'Contract':value===false?'LOI':'—';
  if(field.kind==='boolean')return value===true?'Yes':value===false?'No':'—';
  if(Array.isArray(value))return value.length?value.map(v=>field.kind==='files'?fileLabel(v):field.kind==='rows'?v.name:String(v??'')).join('\n'):(field.kind==='files'?'No file attached':'—');
  return String(value);
}
export function Field({field,value,onChange,onCancelBuildings,disabled,compact=false,unavailableText='Unavailable'}){
  if(!field)return null;
  if(field.valueAvailable===false)return <ReadField label={field.label} value={unavailableText}/>;
  const editable=field.mappedEdit&&['ordinary','later','core','gcRoster','reference'].includes(field.lane);
  const canChange=!disabled&&field.editable;
  if(field.key==='contractFlag')return <ProjectContractType value={value} disabled={!canChange||!editable} onChange={onChange}/>;
  if(field.kind==='multiChoice')return <ProjectSubmittals choices={field.choices} value={value} disabled={!canChange||!editable} onChange={onChange}/>;
  if(field.kind==='lookup')return <ProjectSetupIdentityPicker label={field.label} value={value}
    options={field.options||[]} currentLabel={value===field.selectionId?field.value||'':''} allowClear={field.allowClear===true}
    disabled={!canChange||!editable} onChange={onChange}/>;
  if(field.kind==='rows')return <div className="bid-edit-field wide"><ProjectBuildingRows rows={value}
    editable={editable&&field.editable} disabled={!canChange} onChange={onChange}
    onCancel={canCancelEmptyBuildingDraft(field)?onCancelBuildings:undefined}/></div>;
  const textValue=valueText(field,value);
  if(field.section==='services')return <div className="project-information-item"><span>{field.key==='folderCreated'?'Folder created (recorded)':field.key==='dropboxFolderName'?'Dropbox folder name':field.label}</span><strong>{recordedProjectValue(value,field.kind)}</strong></div>;
  if(field.lane==='accountingReview')return <ReadField label={field.label==='OHP'?'OH&P':field.label} value={value}/>;
  if(field.lane==='workflow')return <div className="project-information-item"><span>{field.label}</span><strong>{recordedProjectValue(value,field.kind)}</strong></div>;
  const numeric=['integer','number','moneyText','percentText'].includes(field.kind);
  const wide=['textarea','rows','files','multiChoice'].includes(field.kind);
  const affix=projectFieldAffix(field);
  if(!editable&&field.kind!=='boolean'&&field.kind!=='choice'&&field.kind!=='multiChoice'&&field.kind!=='integer'&&field.kind!=='date')return <div className={`bid-edit-field ${wide?'wide':''}`}><span className={compact?'m9b-supplier-field-label':undefined}>{field.label}</span>
    <div className="m9b-read-value">{textValue}</div></div>;
  // Grouping is presentation-only; keep the canonical draft values and save contract.
  const groupedQuantity=field.kind==='integer'&&field.lane==='metrics';
  const input=affix==='$'||groupedQuantity
    ?<MoneyInput maxFractionDigits={groupedQuantity?0:field.kind==='moneyText'?4:null}
      value={groupedQuantity?quantityWholeDisplay(value):value??''} disabled={!canChange||!editable} onValueChange={onChange}/>
    :<input type={field.kind==='email'?'email':field.kind==='date'?'date':numeric?'number':'text'} min={numeric?0:undefined} step={field.kind==='integer'?1:numeric?'any':undefined} inputMode={field.kind==='integer'?'numeric':numeric?'decimal':undefined} value={field.lane==='metrics'?quantityWholeDisplay(value):field.kind==='percentText'?String(value??'').trim().replace(/%$/,'').trim():field.kind==='date'&&typeof value==='string'&&/^\d{4}-\d{2}-\d{2}/.test(value)?value.slice(0,10):value??''} disabled={!canChange||!editable} onChange={e=>onChange(e.target.value)}/>;
  return <label className={`bid-edit-field ${wide?'wide':''}`}><span className={compact?'m9b-supplier-field-label':undefined}>{field.label}</span>
    {field.kind==='boolean'?<select value={value===true?'true':value===false?'false':''} disabled={!canChange||!editable} onChange={e=>onChange(e.target.value==='true')}>
      <option value="" disabled>Not selected</option><option value="true">Yes</option><option value="false">No</option></select>
    :field.kind==='choice'?<select value={value??''} disabled={!canChange||!editable} onChange={e=>onChange(e.target.value)}>
      <option value="" disabled>Select…</option>{value&&!field.choices.includes(value)&&<option value={value} disabled>{value} (historical)</option>}
      {field.choices.map(choice=><option key={choice} value={choice}>{choice}</option>)}</select>
    :field.kind==='textarea'?<textarea rows="3" value={value??''} disabled={!canChange||!editable} onChange={e=>onChange(e.target.value)}/>
    :affix?<span className={`project-value-affix ${affix==='$'?'prefix':'suffix'}`}><span aria-hidden="true">{affix}</span>{input}</span>
    :input}
  </label>;
}
