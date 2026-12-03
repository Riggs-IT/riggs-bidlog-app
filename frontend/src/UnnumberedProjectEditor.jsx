import {ActiveProjectEditorLayout,ActiveProjectHeaderControls,ActiveProjectFooter,ActiveProjectReferenceSections} from './ActiveProjectEditorSections.jsx';
import {OFFICE_ROLES,officeDescriptor,contactDescriptor,gcContacts,GC_ROLES} from './activeProjectTeamModel.mjs';
import {Field} from './ProjectEditorField.jsx';
import {ActiveProjectOfficeTeam,ActiveProjectGcTeam,ActiveProjectGcPicker} from './ActiveProjectTeamSections.jsx';
import ProjectFieldTeam from './ProjectFieldTeam.jsx';
import ActiveProjectAdditionalMembers from './ActiveProjectAdditionalMembers.jsx';
import ProjectExternalTeam from './ProjectExternalTeam.jsx';
import ProjectServiceBindings from './ProjectServiceBindings.jsx';
import {useSupplierDocuments,SupplierDocumentCell} from './PendingSupplierDocuments.jsx';
import ProjectTeamPopup from './ProjectTeamPopup.jsx';
import {useEffect,useLayoutEffect,useRef,useState} from 'react';
import ActionToast from './ActionToast.jsx';
import useGcReference from './useGcReference.js';
import FloatingEditorShell from './FloatingEditorShell.jsx';
import ActiveProjectSection from './ActiveProjectSection.jsx';
import ProjectReferenceContactCard from './ProjectReferenceContactCard.jsx';
import ProjectQuantitiesLayout from './ProjectQuantitiesLayout.jsx';
import ProjectMetricsFields from './ProjectMetricsFields.jsx';
import {saveProjectEditLanes} from './projectEditorSave.mjs';
import {projectEditorSectionFields,beginProjectBuildings,cancelEmptyBuildingDraft} from './projectEditorLayout.mjs';
import {validateMetricEdits} from './projectMetricsEditor.mjs';
import useActiveProjectMetrics from './useActiveProjectMetrics.js';
import {mayEditActiveProject,requestSetup,createSetupOperationId,validateForm206Directory} from './projectSetupAuthoring.mjs';
import {GROUPS,validateJisDetail,buildJisChanges,referenceValue} from './unnumberedProjectEditor.mjs';

export default function UnnumberedProjectEditor({setupId,user,onLeave,onSaved,onRefresh}){
  const [detail,setDetail]=useState(null),[values,setValues]=useState({}),[busy,setBusy]=useState(true),[error,setError]=useState(null),[notice,setNotice]=useState(null),[uncertain,setUncertain]=useState(false),[cycle,setCycle]=useState(0);
  const root=useRef(null),saving=useRef(false),footerRef=useRef(null);
  const [toastBottom,setToastBottom]=useState(140);
  const [form206,setForm206]=useState(null);
  const inspector=mayEditActiveProject(user);
  const {items:form140,refresh:refreshGcDirectory}=useGcReference(inspector);
  useEffect(()=>{
    if(!inspector){setForm206(null);return;}
    const abort=new AbortController();setForm206(null);
    requestSetup('/api/project-setups/authoring/form206?projectEditor=true',{signal:abort.signal})
      .then(body=>{if(!abort.signal.aborted)setForm206(validateForm206Directory(body));})
      .catch(()=>{if(!abort.signal.aborted)setForm206(null);});
    return ()=>abort.abort();
  },[inspector,user?.eid,cycle]);
  useLayoutEffect(()=>{
    const footer=footerRef.current;if(!footer)return;
    const position=()=>setToastBottom(Math.max(16,window.innerHeight-footer.getBoundingClientRect().top+12));
    position();const observer=typeof ResizeObserver==='undefined'?null:new ResizeObserver(position);
    observer?.observe(footer);window.addEventListener('resize',position);
    return ()=>{observer?.disconnect();window.removeEventListener('resize',position);};
  },[Boolean(detail),detail?.writeEnabled]);
  const author=mayEditActiveProject(user);
  const {editor:metricsEditor,state:metricsState,dirty:metricsDirty}=useActiveProjectMetrics(null,author,setupId);
  const metricReview=metricsState.unresolved||metricsState.conflict;
  const [additionalDirty,setAdditionalDirty]=useState(false),[additionalSaving,setAdditionalSaving]=useState(false);
  const [externalDirty,setExternalDirty]=useState(false),[externalSaving,setExternalSaving]=useState(false);
  const [teamSaving,setTeamSaving]=useState(false);
  const [documentBusy,setDocumentBusy]=useState(false);
  const documents=useSupplierDocuments(setupId,detail?.supplierDocuments,cycle,setDocumentBusy);
  const dirty=Object.keys(values).some(k=>JSON.stringify(values[k])!==JSON.stringify(referenceValue(detail.fields.find(f=>f.key===k))));
  useEffect(()=>{
    const abort=new AbortController();setBusy(true);setError(null);setNotice(null);
    requestSetup(`/api/project-setups/jis/${setupId}${cycle?'?fresh=true':''}`,{signal:abort.signal}).then(body=>{
      if(abort.signal.aborted)return;
      setDetail(validateJisDetail(body,setupId));setValues({});setUncertain(false);
    }).catch(()=>{if(!abort.signal.aborted){setUncertain(true);setError('Unable to load project information.');}})
      .finally(()=>{if(!abort.signal.aborted)setBusy(false);});
    return ()=>abort.abort();
  },[setupId,cycle]);
  useEffect(()=>{if(!dirty&&!uncertain&&!metricsDirty&&!metricReview&&!additionalDirty&&!additionalSaving&&!externalDirty&&!externalSaving&&!teamSaving&&!documentBusy)return;const warn=e=>{e.preventDefault();e.returnValue='';};window.addEventListener('beforeunload',warn);return ()=>window.removeEventListener('beforeunload',warn);},[dirty,uncertain,metricsDirty,metricReview,additionalDirty,additionalSaving,externalDirty,externalSaving,teamSaving,documentBusy]);
  const canEdit=author&&detail?.writeEnabled===true&&!busy&&!uncertain&&!metricsState.saving&&!additionalSaving&&!externalSaving&&!teamSaving&&!documentBusy;
  const canEditMetrics=author&&metricsState.snapshot?.canEdit===true&&!busy&&!metricsState.loading&&!metricsState.saving&&!metricReview&&!uncertain&&!additionalSaving&&!externalSaving&&!teamSaving&&!documentBusy;
  const canSave=(dirty||metricsDirty)&&(!dirty||canEdit)&&(!metricsDirty||canEditMetrics)&&!busy&&!metricReview&&!uncertain&&!additionalSaving&&!externalSaving&&!teamSaving&&!documentBusy&&!metricsState.saving;
  const getValue=f=>Object.hasOwn(values,f.key)?values[f.key]:referenceValue(f);
  function change(field,value){if(canEdit&&field.editable){
    const contacts=field.key==='gcLookupId'&&value!==field.selectionId?detail.fields.filter(f=>f.section==='gc'&&f.editable&&getValue(f)):[];
    if(contacts.length&&!window.confirm('Change GC and clear the existing GC contacts?'))return;
    setValues(old=>({...old,...Object.fromEntries(contacts.map(f=>[f.key,''])),[field.key]:value}));setNotice(null);
  }}
  function cancelBuildingEdit(field){if(canEdit&&field.editable)setValues(old=>cancelEmptyBuildingDraft(old,field));}
  function close(){if(busy||saving.current||metricsState.saving||additionalSaving||externalSaving||teamSaving||documentBusy)return;if((dirty||uncertain||metricsDirty||metricReview||additionalDirty||externalDirty)&&!window.confirm('Discard unsaved changes?'))return;onLeave();}
  function reload(){if(busy||saving.current||metricsState.saving||additionalSaving||externalSaving||teamSaving||documentBusy)return;if((dirty||uncertain&&!!detail||metricsDirty||metricReview||additionalDirty||externalDirty)&&!window.confirm('Refresh the project and discard unsaved local changes? Saved changes will remain saved.'))return;setBusy(true);void metricsEditor.load({force:true});if(inspector)void refreshGcDirectory();void Promise.resolve().then(()=>onRefresh?.()).catch(()=>{});setCycle(v=>v+1);}
  async function save(){
    if(!canSave||saving.current)return;
    let changes={};
    try{
      if(dirty)changes=buildJisChanges(detail,values);
      if(metricsDirty)validateMetricEdits(metricsState.snapshot,metricsState.draft);
    }catch(e){setNotice({type:'error',message:e.message});return;}
    saving.current=true;setBusy(true);setError(null);setNotice(null);
    let fieldsError=null;
    try{
      const result=await saveProjectEditLanes({metricsDirty,fieldsDirty:dirty,
        saveMetrics:()=>metricsEditor.save(),saveFields:async()=>{
          if(!Object.keys(changes).length){setValues({});return true;}
          try{
            const body=await requestSetup(`/api/project-setups/jis/${setupId}`,{method:'PATCH',body:{operationId:createSetupOperationId(),expectedRevision:detail.revision,expectedEntryId:detail.cognitoEntryId,expectedVersion:detail.entryVersion,changes}});
            const accepted=validateJisDetail(body.detail,setupId);
            if(!['VERIFIED','NO_CHANGE'].includes(body.result)||accepted.cognitoEntryId!==detail.cognitoEntryId||accepted.revision!==detail.revision||accepted.entryVersion!==(body.result==='VERIFIED'?detail.entryVersion+1:detail.entryVersion))throw Error('Receipt mismatch');
            setDetail(accepted);setValues({});return true;
          }catch(e){
            setUncertain(true);fieldsError=e.status===422?'Check the project fields and reload.':'Project field save not verified. Reload to review.';return false;
          }
        }});
      if(result.ok){setNotice({type:'success',message:'Changes saved.'});}
      else setNotice({type:'error',message:`${result.saved.includes('metrics')?'Project quantities saved. ':''}${result.failed==='metrics'?'Quantity save not verified. Project fields were not sent.':fieldsError||'Project field save not verified. Reload to review.'}`});
      if(result.saved.length)Promise.resolve().then(()=>onSaved?.()).catch(()=>{});
    }finally{saving.current=false;setBusy(false);}
  }
  function reloadMetrics(){
    if(busy||saving.current||metricsState.saving||additionalSaving||externalSaving||teamSaving||documentBusy)return;
    if((metricsDirty||metricReview)&&!window.confirm('Reload saved quantities? Your unsaved quantity edits will be replaced. No write will be repeated.'))return;
    void metricsEditor.load({force:true});
  }
  function discardChanges(){
    if(busy||saving.current||metricsState.saving||additionalSaving||externalSaving||teamSaving||documentBusy||uncertain||metricsState.unresolved)return;
    if(!window.confirm('Discard all unsaved edits? Changes that already saved will stay saved.'))return;
    setValues({});metricsEditor.discard();setError(null);setNotice(null);
  }
  function renderField(field,compact=false){if(!field)return null;return <Field key={field.key} compact={compact===true} field={field} value={getValue(field)} onChange={value=>change(field,value)} onCancelBuildings={()=>cancelBuildingEdit(field)} disabled={!canEdit}/>;}
  const byKey=new Map((detail?.fields||[]).map(f=>[f.key,f]));
  const officeRoles=OFFICE_ROLES.map(role=>{
    const field=byKey.get(role.key);
    return officeDescriptor(role,field,field?getValue(field):null,canEdit);
  });
  const contacts=gcContacts(Object.fromEntries(GC_ROLES.flatMap(role=>role.keys).map(key=>{
    const field=byKey.get(key);
    return [key,contactDescriptor(field,field?getValue(field):'',canEdit,key)];
  })));
  function changeContacts(changes){
    if(!canEdit||Object.keys(changes).some(key=>!byKey.get(key)?.editable))return;
    setValues(old=>({...old,...changes}));setNotice(null);
  }
  function namedField(key,label){
    const field=byKey.get(key);
    return field?renderField({...field,label:label??field.label}):null;
  }
  function contactCard(key,label,emailKey,addressKeys){
    const field=byKey.get(key);
    if(!field)return null;
    return <ProjectReferenceContactCard field={field} selectedId={getValue(field)} fields={byKey}
      emailKey={emailKey} addressKeys={addressKeys} directories={{gcs:form140,architects:form206?.architects,engineers:form206?.engineers}}
      lookup={key==='gcLookupId'?<ActiveProjectGcPicker value={getValue(field)} options={form140} lookupOptions={field.options??[]} currentLabel={getValue(field)===field.selectionId?field.value||'':''}
        disabled={!canEdit||!field.editable} allowClear={field.allowClear===true} previewing={getValue(field)!==field.selectionId} onChange={v=>change(field,v)} onRetry={refreshGcDirectory}/>:namedField(key,label)}/>;
  }
  const buildingField=byKey.get('buildingNames');
  const buildingRows=buildingField?getValue(buildingField):undefined;
  const canAddBuildings=Boolean(buildingField?.editable&&canEdit);
  function addBuildings(){if(canAddBuildings){const rows=beginProjectBuildings(buildingRows);if(rows)change(buildingField,rows);}}
  function renderSection([id,kicker,title]){
    return <ActiveProjectSection key={id} sectionId={id} kicker={kicker} title={title} className={`bid-edit-section${['admin','parties','design','scope'].includes(id)?` active-project-${id}-section`:''}`} initiallyOpen={['basics','location','admin','parties','design','riggs','gc','scope','buildings','metrics','services'].includes(id)}>
      {id==='services'?<ProjectServiceBindings detail={detail}/>:id==='admin'?<div className="bid-edit-grid two-column active-project-admin-grid">
          {['retention','operationalContractAmount','bond','parcel','ohp','lender','lenderStreet','lenderCityStateZip'].map(key=>namedField(key))}
        </div>
        :id==='basics'?<div className="bid-edit-grid active-project-core-grid">{['jobName','jobType','purpose','contractFlag'].map(key=>namedField(key))}</div>
        :id==='location'?<div className="bid-edit-grid active-project-location-grid">{['streetAddress','cityStateZip','anticipatedStartDate','estimatedDurationMonths'].map(key=>namedField(key))}</div>
        :id==='metrics'?<ProjectMetricsFields state={metricsState} editor={metricsEditor} canEdit={author}
          blocked={busy||uncertain||additionalSaving||externalSaving||teamSaving||documentBusy}
          reference={{squareFootage:byKey.get('squareFootageSF')?.value,cubicYards:byKey.get('cubicYardsCY')?.value}}
          onReload={reloadMetrics}/>
        :id==='parties'?<div className="active-project-parties-grid">
          <div className="active-project-party-block"><h4>Owner / Developer</h4>
            <div className="bid-edit-grid two-column">
              {namedField('ownerName')}{namedField('ownerEmail')}
              {namedField('ownerStreetAddress')}{namedField('ownerCityStateZip')}
            </div>
          </div>
          <div className="active-project-party-block"><h4>General Contractor</h4>
            {contactCard('gcLookupId','General Contractor','gcEmail',['gcStreetAddress','gcCityStateZip'])}
          </div>
        </div>
        :id==='design'?<div className="design-team-section"><div className="project-setup-design-grid">
          {contactCard('architectLookupId','Architect of record','architectEmail',['architectAddress'])}
          {contactCard('structuralEngineerLookupId','Structural engineer of record','structuralEngineerEmail',['structuralEngineerAddress'])}
        </div></div>
        :id==='riggs'?<ActiveProjectOfficeTeam roles={officeRoles} disabled={busy||uncertain||metricsState.saving||additionalSaving||externalSaving||teamSaving||documentBusy} onChange={(key,value)=>{const field=byKey.get(key);if(field)change(field,value);}}/>
        :id==='gc'?<ActiveProjectGcTeam contacts={contacts} disabled={busy||uncertain||metricsState.saving||additionalSaving||externalSaving||teamSaving||documentBusy} onChange={changeContacts}/>
        :id==='scope'?<div className="active-project-scope-grid">
          <div className="active-project-scope-column"><h4>Scope & requirements</h4>
            {namedField('scope')}<div className="active-project-scope-flags">{namedField('leed')}{namedField('ndaRequired')}</div>
          </div>
          <div className="active-project-scope-column"><h4>Notes</h4>
            {namedField('comments')}
          </div>
        </div>
        :<div className={id==='services'?'project-information-grid':id==='admin'?'bid-edit-grid two-column active-project-admin-grid':'bid-edit-grid two-column'}>{projectEditorSectionFields(detail.fields,id).filter(f=>!['superintendentEid','foremanEids','additionalMemberITUserIds'].includes(f.key)).map(renderField)}</div>}
    </ActiveProjectSection>;
  }
  return <FloatingEditorShell eyebrow={author&&detail?.writeEnabled?"ACTIVE PROJECT":"ACTIVE PROJECT · VIEW ONLY"} title={detail?.jobName||'Opening project…'} subtitle={detail?'Job number pending':null}
    backLabel="Back to Projects" onClose={close} saving={busy||metricsState.saving||additionalSaving||externalSaving||teamSaving||documentBusy} className="bid-log-edit-drawer active-project-edit-drawer project-setup-editor" bodyClassName="bid-log-edit-body project-setup-body" scrollSurface
    headerActions={detail?<ActiveProjectHeaderControls rootRef={root} onRefresh={reload} busy={busy&&!saving.current} disabled={busy||metricsState.saving||additionalSaving||externalSaving||teamSaving||documentBusy}/>:null}
    footer={detail&&author&&detail.writeEnabled?<ActiveProjectFooter footerRef={footerRef} saving={busy&&saving.current||metricsState.saving} dirty={dirty||metricsDirty} teamDirty={additionalDirty||externalDirty} review={uncertain||metricReview}
      canDiscard={!busy&&!uncertain&&!metricsState.unresolved&&!metricsState.saving&&!additionalSaving&&!externalSaving&&!teamSaving&&!documentBusy&&(dirty||metricsDirty||metricReview)} canSave={canSave} onDiscard={discardChanges} onSave={()=>void save()}/>:null}>
    {busy&&!detail&&<div className="bid-edit-message" role="status">Loading latest project values…</div>}
    {error&&<div className="bid-edit-message error" role="alert">{error} {!detail&&<button type="button" className="secondary-button" disabled={busy} onClick={reload}>Retry</button>}</div>}
    <ActionToast message={notice?.message} type={notice?.type} style={{bottom:toastBottom}} onDismiss={()=>setNotice(null)}/>
    {typeof detail?.holdReason==='string'&&detail.holdReason&&<small role="status">Project editing is restricted: {detail.holdReason.replaceAll("_"," ").toLowerCase()}.</small>}
    {detail&&<>
      <ActiveProjectEditorLayout rootRef={root}
        basics={renderSection(GROUPS[0])} location={renderSection(GROUPS[1])}
        quantities={<ProjectQuantitiesLayout rows={buildingRows} canAdd={canAddBuildings} editing={Object.hasOwn(values,"buildingNames")} onAdd={addBuildings}
          metrics={renderSection(['metrics','METRICS','Project Metrics'])}
          commercial={renderSection(['admin','ADMINISTRATION','Contract & Financial Details'])}
          buildings={renderSection(GROUPS[8])}/>}
        parties={renderSection(GROUPS[3])} design={renderSection(GROUPS[4])}
        riggs={renderSection(GROUPS[5])} gc={renderSection(GROUPS[6])}
        staffing={<ActiveProjectSection sectionId="fieldTeam" kicker="TEAM" title="Field Team" initiallyOpen>
          <ProjectFieldTeam projectName={detail.jobName} setupId={setupId} reloadKey={cycle} canSaveStaffing={author} anticipatedStart={byKey.get('anticipatedStartDate')?.value}
            duration={byKey.get('estimatedDurationMonths')?.value} canInspect={inspector} blocked={busy||metricsState.saving||uncertain||additionalSaving||externalSaving||teamSaving||documentBusy}/>
        </ActiveProjectSection>}
        additional={<ActiveProjectSection sectionId="additionalMembers" kicker="TEAM" title="Additional Team" initiallyOpen>
          <ProjectTeamPopup projectName={detail.jobName} internalAvailable={inspector}
            canEdit={author} blocked={busy||metricsState.saving||additionalSaving||externalSaving||teamSaving||documentBusy}
            internalDirty={additionalDirty} externalDirty={externalDirty}
            internalSaving={additionalSaving} externalSaving={externalSaving} onCombinedSavingChange={setTeamSaving}
            internal={<ActiveProjectAdditionalMembers setupId={setupId} canEdit={author} canInspect={inspector}
              blocked={busy||metricsState.saving||uncertain||externalSaving} reloadKey={cycle}
              onDirtyChange={setAdditionalDirty} onSavingChange={setAdditionalSaving}/>}
            external={<ProjectExternalTeam setupId={setupId} canEdit={author}
              blocked={busy||metricsState.saving||uncertain||additionalSaving}
              reloadKey={cycle} onDirtyChange={setExternalDirty} onSavingChange={setExternalSaving}/>}/>
        </ActiveProjectSection>}
        scope={renderSection(GROUPS[7])}
        reference={<><ActiveProjectReferenceSections fields={detail.fields} renderField={(key,compact=false)=>key.endsWith('Files')&&documents.available?<div key={key}>{renderField(byKey.get(key),compact)}<SupplierDocumentCell setupId={setupId} category={key} model={documents} blocked={busy||uncertain||metricsState.saving||additionalSaving||externalSaving||teamSaving||dirty||metricsDirty||additionalDirty||externalDirty}/></div>:renderField(byKey.get(key),compact)}/>{renderSection(GROUPS[14])}</>}/></>}
  </FloatingEditorShell>;
}
