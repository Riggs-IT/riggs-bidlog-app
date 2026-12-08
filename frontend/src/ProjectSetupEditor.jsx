import {useCallback,useEffect,useMemo,useRef,useState} from 'react';
import useGcReference from './useGcReference.js';
import FloatingEditorShell from './FloatingEditorShell.jsx';
import BidLogConfirmDialog from './BidLogConfirmDialog.jsx';
import ProjectBuildingRows from './ProjectBuildingRows.jsx';
import {draftBuildingRows,draftBuildingValues,buildingCountNeedsReview,buildingsReadyForCreate,setupCreateVisible,setupCreateEnabled} from './projectSetupActions.mjs';
import ProjectSetupIdentityPicker from './ProjectSetupIdentityPicker.jsx';
import ProjectFieldTeam from './ProjectFieldTeam.jsx';
import {legacyDraftFieldTeam,draftFieldTeamReady} from './draftFieldTeam.mjs';
import DesignTeamContactDetails from './DesignTeamContactDetails.jsx';
import {GcProjectTeam,RiggsProjectTeam} from './ProjectSetupTeamSections.jsx';
import {setupReadiness} from './projectSetupReadiness.mjs';
import {validateSavedReadiness} from './projectSetupServerReadiness.mjs';
import {applyDraftChanges,buildDraftChanges,currentAwardReference,mayAuthor,openSetup,readPath,requestSetup,
  setPath,setupError,validateDraft,validateEditReceipt,validateIdentityDirectory,createSetupOperationId,validateForm206Directory,mayInspectSetup,gcContactContextHasData,resolveAwardedGcSelection,canPrefillAwardedGc} from './projectSetupAuthoring.mjs';

const PROJECT_TYPES = ['Tilt','CIP','PRE','SITE','Other'];
const PURPOSES = ['RET','OFF','PAR','IND','EDU','MED','RES','MIX','DAT','STG','SIDE'];

export default function ProjectSetupEditor({intent,user,onLeave,onSaved,onCreated,backLabel='Drafts'}) {
  const [record,setRecord] = useState(null);
  const [form,setForm] = useState(null);
  const [touched,setTouched] = useState(new Set());
  const [choices,setChoices] = useState(null);
  const [busy,setBusy] = useState(() => Boolean(intent && mayInspectSetup(user)));
  const [error,setError] = useState(null);
  const [notice,setNotice] = useState(null);
  const [reference,setReference] = useState(null);
  const [referenceBusy,setReferenceBusy] = useState(false);
  const [referenceError,setReferenceError] = useState(null);
  const [referenceCycle,setReferenceCycle] = useState(0);
  const [directory,setDirectory] = useState(null);
  const [directoryError,setDirectoryError] = useState(null);
  const [directoryBusy,setDirectoryBusy] = useState(false);
  const [directoryRetry,setDirectoryRetry] = useState(0);
  const [form206Directory,setForm206Directory] = useState(null);
  const [form206Busy,setForm206Busy] = useState(false);
  const [form206Error,setForm206Error] = useState(false);
  const [uncertain,setUncertain] = useState(false);
  const [checklistOpen,setChecklistOpen] = useState(false);
  const [savedReadiness,setSavedReadiness] = useState(null);
  const [readinessUnavailable,setReadinessUnavailable] = useState(false);
  const haloTimer = useRef(null);
  const haloNode = useRef(null);
  const checklistRef = useRef(null);
  const [conflict,setConflict] = useState(false);
  const [initialization,setInitialization]=useState(null);
  const [creationHold,setCreationHold]=useState(false);
  const [createConfirm,setCreateConfirm]=useState(false);
  const [fieldTeamState,setFieldTeamState]=useState(null);
  const initializationLocked=creationHold || Boolean(initialization?.enabled && initialization.lanes?.FORM19!=='ABSENT');
  const controller = useRef(null);
  const sequence = useRef(0);
  const saving = useRef(false);
  const pending = useRef(null);
  const openOperation = useRef(null);
  const gcDefaultHandled = useRef(null);
  const dirty = touched.size > 0;
  const author = mayAuthor(user);
  const inspector = mayInspectSetup(user);
  const managementPreview = inspector && !author;
  const readiness=setupReadiness(form||{},directory);
  const buildingRows=draftBuildingRows(form);
  const buildingReview=buildingCountNeedsReview(form);
  const legacyFieldTeam=legacyDraftFieldTeam(form||{});
  const staffingReady=draftFieldTeamReady({setupId:record?.setupId,values:form,state:fieldTeamState});
  const showCreate=setupCreateVisible({record,form,author,directory,readiness,initialization,locked:initializationLocked}) && staffingReady;
  const createEnabled=setupCreateEnabled({visible:showCreate,busy,dirty,uncertain,conflict,confirming:createConfirm});
  const {items:form140Options,error:form140Error}=useGcReference(inspector);
  const selectedForm140=useMemo(()=>{
    if (!form?.gcLookupId || !Array.isArray(form140Options)) return null;
    const matches=form140Options.filter(row=>row.cognitoLookupId===form.gcLookupId);
    return matches.length===1?matches[0]:null;
  },[form?.gcLookupId,form140Options]);
  // Default to the exact verified awarded contractor, not an arbitrary name.
  // Ambiguous or missing evidence leaves the dropdown available for manual choice.
  const awardedGcLookupId=useMemo(()=>resolveAwardedGcSelection(
    reference?.gcSourceLabel,directory,form140Options
  ),[reference?.gcSourceLabel,directory,form140Options]);
  useEffect(()=>{
    if (!author || busy || uncertain || conflict || initializationLocked || !form || !record) return;
    if (gcDefaultHandled.current===record.setupId || !canPrefillAwardedGc(record,form,touched,awardedGcLookupId)) return;
    gcDefaultHandled.current=record.setupId;
    setForm(current=>setPath(current,'gcLookupId',awardedGcLookupId));
    setTouched(previous=>new Set([...previous,'gcLookupId']));
  },[author,busy,uncertain,conflict,initializationLocked,record,form,touched,awardedGcLookupId]);
  useEffect(()=>()=>{if(haloTimer.current) window.clearTimeout(haloTimer.current);},[]);
  useEffect(()=>{
    if(!checklistOpen) return;
    const onOutside=event=>{if(!checklistRef.current?.contains(event.target)) setChecklistOpen(false);};
    document.addEventListener('pointerdown',onOutside);
    return ()=>document.removeEventListener('pointerdown',onOutside);
  },[checklistOpen]);

  const load = useCallback(async (selection = intent) => {
    if (!mayInspectSetup(user)) return;
    // A preview may open an already saved SetupID, never an Award-intent path
    // because that existing GET path can perform lifecycle reconciliation.
    if (!author && !selection?.setupId) {
      setError('Preview is available for saved drafts only.');
      return;
    }
    controller.current?.abort();
    const abort = new AbortController();controller.current=abort;
    const seq = ++sequence.current;
    setBusy(true);setError(null);setChoices(null);setReference(null);setReferenceError(null);setFieldTeamState(null);
    try {
      if (author) openOperation.current ||= createSetupOperationId();
      const result = await openSetup(selection,{operationId:author ? openOperation.current : undefined,signal:abort.signal});
      if (seq !== sequence.current || abort.signal.aborted) return;
      if (result.context) {setChoices(result.context);setRecord(null);return;}
      // Always refresh the awarded-bid reference for the opened saved draft.
      // Historical/open-context reference values are not used as write identities.
      setReference(null);
      setReferenceCycle(value=>value+1);
      setRecord(result.setup);setForm(structuredClone(result.setup.values));
      setTouched(new Set());setConflict(false);setUncertain(false);pending.current=null;
      setNotice(null);
      if (author) onSaved?.(result.setup.setupId);
    } catch (cause) {
      if (seq !== sequence.current || abort.signal.aborted) return;
      setError(setupError(cause));
    } finally {
      if (seq === sequence.current) setBusy(false);
    }
  }, [intent?.setupId,intent?.originalBidLogId,user?.eid,author,inspector]);

  useEffect(() => {
    void load();
    return () => {sequence.current+=1;controller.current?.abort();};
  },[load]);
  useEffect(() => {
    if (!record?.setupId || !inspector) {setDirectory(null);return;}
    const abort=new AbortController();
    setDirectoryBusy(true);setDirectoryError(null);
    requestSetup('/api/project-setups/authoring/identities',{signal:abort.signal})
      .then(data=>{if (!abort.signal.aborted) setDirectory(validateIdentityDirectory(data));})
      .catch(()=>{if (!abort.signal.aborted) {setDirectory(null);setDirectoryError('Verified lookup directory unavailable. Existing draft fields are preserved.');}})
      .finally(()=>{if (!abort.signal.aborted) setDirectoryBusy(false);});
    return ()=>abort.abort();
  },[record?.setupId,inspector,directoryRetry]);

  useEffect(() => {
    if (!record?.setupId || !inspector) {setForm206Directory(null);return;}
    const abort=new AbortController();
    setForm206Busy(true);setForm206Error(false);setForm206Directory(null);
    requestSetup('/api/project-setups/authoring/form206',{signal:abort.signal})
      .then(data=>{if (!abort.signal.aborted) setForm206Directory(validateForm206Directory(data));})
      .catch(()=>{if (!abort.signal.aborted) {setForm206Directory(null);setForm206Error(true);}})
      .finally(()=>{if (!abort.signal.aborted) setForm206Busy(false);});
    return ()=>abort.abort();
  },[record?.setupId,inspector,directoryRetry]);

  // Read a saved-revision assessment from the protected Data API. UI edits are
  // advisory; only an explicit Save changes the SQL draft revision. This GET
  // cannot mark Ready or create a Cognito entry (including in management preview).
  useEffect(() => {
    if (!record?.setupId || !inspector) {setSavedReadiness(null);return;}
    const abort=new AbortController();
    setSavedReadiness(null);setReadinessUnavailable(false);
    requestSetup(`/api/project-setups/drafts/${record.setupId}/readiness?expected_revision=${record.revision}`,
      {signal:abort.signal})
      .then(value=>{if(!abort.signal.aborted) setSavedReadiness(
        validateSavedReadiness(value,record.setupId,record.revision));})
      .catch(()=>{if(!abort.signal.aborted) {setSavedReadiness(null);setReadinessUnavailable(true);}});
    return ()=>abort.abort();
  },[record?.setupId,record?.revision,inspector]);

  // Read the current Awarded reference automatically when a draft opens/reloads.
  // A separate AbortController prevents a stale draft response from replacing the new one.
  useEffect(() => {
    if (!record?.setupId || !inspector) return;
    const abort=new AbortController();
    setReferenceBusy(true);setReferenceError(null);
    currentAwardReference(record.originalBidLogId,{signal:abort.signal})
      .then(value=>{if (!abort.signal.aborted) setReference(value);})
      .catch(()=>{if (!abort.signal.aborted) {
        setReference(null);setReferenceError('Awarded reference unavailable.');
      }})
      .finally(()=>{if (!abort.signal.aborted) setReferenceBusy(false);});
    return ()=>abort.abort();
  },[record?.setupId,record?.originalBidLogId,referenceCycle,inspector]);

  useEffect(() => {
    if (!dirty && !uncertain && !busy) return;
    const warn = event => {event.preventDefault();event.returnValue='';};
    window.addEventListener('beforeunload',warn);
    return () => window.removeEventListener('beforeunload',warn);
  },[dirty,uncertain,busy]);

  function goToSection(sectionId) {
    const target=document.getElementById(sectionId);
    setChecklistOpen(false);
    if(!target) return;
    haloNode.current?.classList.remove('setup-section-halo');
    if(haloTimer.current) window.clearTimeout(haloTimer.current);
    target.scrollIntoView({behavior:window.matchMedia?.('(prefers-reduced-motion: reduce)').matches?'auto':'smooth',block:'center'});
    target.classList.add('setup-section-halo');haloNode.current=target;
    haloTimer.current=window.setTimeout(()=>{target.classList.remove('setup-section-halo');haloNode.current=null;},1500);
  }
  function change(path,value) {
    if (!inspector) return;
    if (path==='gcLookupId') gcDefaultHandled.current=record?.setupId;
    if (path==='gcLookupId' && form?.gcLookupId!==value && gcContactContextHasData(form?.gcContactInfo)) {
      setError('This draft already has company-specific GC contacts. Changing the verified contractor requires a separate contact-history review; no changes were saved.');
      return;
    }
    setError(null);
    setForm(current=>setPath(current,path,value));
    setTouched(previous=>new Set([...previous,path]));
    setNotice(null);
  }
  useEffect(()=>{
    setInitialization(null);
    if (!record?.setupId || !author) return;
    const abort=new AbortController();
    requestSetup(`/api/project-setups/authoring/drafts/${record.setupId}/initialization`,{signal:abort.signal})
      .then(value=>{if (!abort.signal.aborted && value.setupId===record.setupId && typeof value.enabled==='boolean') setInitialization({...value,savedRevision:record.revision});})
      .catch(()=>{}); // old/unreleased bridge remains draft-only
    return ()=>abort.abort();
  },[record?.setupId,record?.revision,author]);
  function changeBuildings(rows) {
    if (!inspector || busy || uncertain || conflict || initializationLocked) return;
    const values=draftBuildingValues(rows);
    setForm(current=>({...current,...values}));
    setTouched(previous=>new Set([...previous,'buildingNames','numberOfBuildings']));
    setError(null);setNotice(null);
  }
  async function initialize() {
    setCreateConfirm(false);
    if (!createConfirm || saving.current || !setupCreateEnabled({visible:showCreate,busy,dirty,uncertain,conflict}) || !record) return;
    saving.current=true;setBusy(true);setError(null);
    try {
      const result=await requestSetup(`/api/project-setups/authoring/drafts/${record.setupId}/initialize`,{
        method:'POST',body:{operationId:createSetupOperationId(),expectedRevision:record.revision}});
      if (result.setupId!==record.setupId || result.lanes?.FORM19!=='VERIFIED') throw new Error('unverified');
      setInitialization(result);
    } catch {
      setCreationHold(true);setError('Project creation not confirmed. Do not submit again. Refresh the project status or contact administration.');
      return;
    } finally {saving.current=false;setBusy(false);}
    // Verified creation is not a normal draft close. The parent returns to Active Projects.
    onCreated?.(record.setupId);
  }
  function leave() {
    // The shared confirm dialog owns Escape while it is open.
    if (busy || createConfirm) return;
    if ((dirty || uncertain) && !window.confirm(managementPreview ? 'Discard preview selections? Nothing has been saved.' : 'Leave with unsaved or unverified changes? Your last saved draft will remain available.')) return;
    onLeave();
  }
  function reload() {
    if (busy || !record) return;
    if ((dirty || uncertain) && !window.confirm(managementPreview ? 'Discard preview selections and reload the saved draft?' : 'Replace these entries with the latest saved draft? This does not undo any confirmed save.')) return;
    void load({setupId:record.setupId});
  }
  async function save(leaveAfter=false) {
    if (saving.current || busy || !record || !author || conflict || initializationLocked) return;
    saving.current=true;setBusy(true);setError(null);
    let sent=false;
    try {
      if (!pending.current) {
        const changes=buildDraftChanges(record.values,form,touched);
        if (!Object.keys(changes).length) {
          setTouched(new Set());
          if (leaveAfter) onLeave();
          else setNotice('No changes to save.');
          return;
        }
        pending.current={operationId:createSetupOperationId(),expectedRevision:record.revision,changes};
      }
      const body=pending.current;
      sent=true;
      const response=await requestSetup(`/api/project-setups/authoring/drafts/${record.setupId}/edits`,{method:'PATCH',body});
      const receipt=validateEditReceipt(response,record.setupId,body);
      // The verified immutable receipt is success even if the next GET fails.
      const accepted={...record,values:applyDraftChanges(record.values,body.changes),revision:receipt.revision};
      pending.current=null;setUncertain(false);setConflict(false);setTouched(new Set());
      setRecord(accepted);setForm(structuredClone(accepted.values));
      setNotice('Draft saved.');
      onSaved?.(accepted.setupId);
      if (leaveAfter) {onLeave();return;}
      try {
        const current=validateDraft(await requestSetup(`/api/project-setups/drafts/${accepted.setupId}`));
        if (current.setupId !== accepted.setupId) throw new Error();
        setRecord(current);setForm(structuredClone(current.values));
      } catch {
        setNotice('Draft saved, but the latest copy could not be reloaded. Reload before making another change.');
        setConflict(true);
      }
    } catch (cause) {
      if (!sent) {setError(cause.message || 'Check the entered values.');pending.current=null;return;}
      const unknown = !cause.status || cause.status >= 500;
      setUncertain(unknown);
      if (!unknown) pending.current=null;
      if (cause.status === 409) setConflict(true);
      setError(setupError(cause));
      // No redirect and no automatic retry after any failed/uncertain save.
    } finally {saving.current=false;setBusy(false);}
  }
  function input(path,label,type='text',options={}) {
    const value=readPath(form,path);
    const inputMode=options.inputMode || (options.decimal ? 'decimal' : undefined);
    return <label key={path} className={`bid-edit-field ${options.className || ''}`.trim()}><span>{label}</span>
      <input type={type} value={value ?? ''} maxLength={options.maxLength || 1000}
        inputMode={inputMode}
        step={type==='number' ? '1' : undefined} min={type==='number' ? (path==='numberOfBuildings'?0:1) : undefined}
        placeholder={options.placeholder}
        onChange={event=>change(path,event.target.value)}/>
      {options.help && <small>{options.help}</small>}
    </label>;
  }
  function select(path,label,values,options={}) {
    const value=readPath(form,path) ?? '';
    return <label key={path} className={`bid-edit-field ${options.className || ''}`.trim()}><span>{label}</span>
      <select value={value} onChange={event=>change(path,event.target.value)}>
        <option value="">—</option>
        {values.map(option=><option key={option} value={option}>{option}</option>)}
      </select>
      {options.help && <small>{options.help}</small>}
    </label>;
  }
  function yesNo(path,label) {
    const value=readPath(form,path);
    return <label className="bid-edit-field" key={path}><span>{label}</span>
      <select value={value === null ? '' : String(value ?? '')} onChange={event=>change(path,event.target.value)}>
        <option value="">Not supplied</option><option value="true">Yes</option><option value="false">No</option>
      </select>
    </label>;
  }
  function textarea(path,label,options={}) {
    return <label className={`bid-edit-field wide ${options.className || ''}`.trim()}><span>{label}</span>
      <textarea rows={options.rows || 4} maxLength={20000} value={readPath(form,path) ?? ''}
        placeholder={options.placeholder}
        onChange={event=>change(path,event.target.value)}/>
      {options.help && <small>{options.help}</small>}
    </label>;
  }
  function sectionHeading(kicker,title,description) {
    return <div className="project-setup-section-heading">
      <div><span className="section-kicker">{kicker}</span><h3>{title}</h3></div>
      {description && <p>{description}</p>}
    </div>;
  }
  function awardedGcReference() {
    return <div className="project-setup-reference-card">
      <div>
        <span className="section-kicker">AWARDED GC</span>
        <strong>{referenceBusy ? 'Loading…' : reference?.gcSourceLabel || 'Not available'}</strong>
      </div>

    </div>;
  }

  return <><FloatingEditorShell eyebrow="PROJECT SETUP" title={record?.values.jobName || 'Project setup'}
    subtitle={managementPreview ? 'Management preview · selections are not saved' : record ? 'Project setup in progress' : 'Opening project setup'}
    backLabel={backLabel} onClose={leave} saving={busy}
    className={`bid-log-edit-drawer project-setup-editor${managementPreview ? " project-setup-management-preview" : ""}`} bodyClassName="bid-log-edit-body project-setup-body" scrollSurface
    headerActions={record && <div ref={checklistRef} className="project-setup-checklist-anchor"
      onKeyDownCapture={event=>{if(event.key==='Escape' && checklistOpen){event.stopPropagation();setChecklistOpen(false);}}}>
      <button type="button" className="project-setup-status-badge project-setup-checklist-toggle"
        aria-expanded={checklistOpen} aria-controls="project-setup-checklist-popover"
        onClick={()=>setChecklistOpen(v=>!v)}>Draft · {readiness.filled}/{readiness.total}</button>
      {checklistOpen && <div id="project-setup-checklist-popover" role="group" aria-label="Setup checklist"
        className="project-setup-checklist-popover">
        <div className="project-setup-checklist-title"><strong>Setup checklist</strong><small>Review only · save incomplete drafts</small></div>
        {readiness.items.map(item=><button type="button" className="project-setup-check-item" key={item.field}
          onClick={()=>goToSection(item.sectionId)}>
          <span className={item.filled&&!item.unverified?'is-done':'is-pending'} aria-hidden="true">{item.filled&&!item.unverified?'✓':'○'}</span>
          <span>{item.label}</span><small>{item.unverified?'Verify':item.filled?'Done':'To do'}</small>
        </button>)}
        <small className="project-setup-checklist-disclaimer">
          {showCreate ? (dirty ? 'Save the draft before creating the project.' : 'Checklist complete. Create Project verifies the saved draft.') : savedReadiness
            ? `JIS blocked · ${savedReadiness.missingReviewFields.length} draft fields to review · ${savedReadiness.blockers.length} Form 19 integration checks`
            : readinessUnavailable ? 'Saved-revision readiness unavailable. Draft saves remain unchanged.'
            : 'Checking saved-revision readiness…'}
        </small>
      </div>}
    </div>}
    footer={<footer className="bid-log-edit-footer floating-editor-footer">
      <div className="floating-editor-footer-status">
        <small>{managementPreview ? (dirty ? 'Preview selections · not saved' : 'View only · no submissions') : dirty?(showCreate?'Save draft before creating':'Unsaved changes'):record?'All changes saved':busy?'Opening draft…':'Draft not loaded'}</small>
      </div>
      <div className="bid-log-edit-footer-actions">
        {record && author && <>
          <button type="button" className="secondary-button" onClick={()=>void save(false)} disabled={busy||conflict||initializationLocked}>
            {uncertain?'Retry exact save':'Save draft'}</button>
          {showCreate ? <button type="button" className="bid-log-save-button project-setup-save-close" onClick={()=>setCreateConfirm(true)} disabled={!createEnabled}>
            Create Project</button> : <button type="button" className="bid-log-save-button project-setup-save-close" onClick={()=>void save(true)} disabled={busy||conflict||initializationLocked}>
            {busy?'Saving…':'Save & Close'}</button>}
        </>}
      </div></footer>}>
    {managementPreview && <div className="management-preview-notice management-preview-drawer-notice" role="note">
      <strong>UNDER DEVELOPMENT · VIEW ONLY</strong>
      <span>Explore fields and dropdowns. Nothing you change here is saved.</span>
    </div>}
    {!inspector && <p role="alert" className="bid-edit-message error">You do not have permission to view project setup drafts.</p>}
    {busy && !record && <p role="status" className="bid-edit-message">Opening project setup…</p>}
    {error && <div role="alert" className="bid-edit-message error"><span>{error}</span>
      {!record && <button className="secondary-button" disabled={busy} onClick={()=>void load()}>Retry setup only</button>}
      {record && <button className="secondary-button" disabled={busy} onClick={reload}>Reload saved draft</button>}
    </div>}
    {!busy && !record && !choices && !error && inspector && (
      <p role="status" className="bid-edit-message">No draft loaded. Return to Drafts to select a project.</p>
    )}
    {notice && <p role="status" className="bid-edit-message project-setup-notice">{notice}</p>}
    {choices && <section className="bid-edit-section project-setup-choice-card">
      {sectionHeading('PROJECT RELATIONSHIP',choices.mode==='CHOOSE_CHILD'?'Choose the project setup to continue':'Review the existing project relationship',
        choices.mode==='EXISTING_JOB_REVIEW'?'This award is already linked to a project. Another project setup will not be started automatically.':'This award has more than one saved child setup. Choose the one you intend to continue.')}
      <div className="project-setup-choice-actions">
        {choices.choices.map(c=><button key={c.setupId} type="button" className="secondary-button" disabled={busy}
          onClick={()=>void load({setupId:c.setupId})}>{c.jobName || 'Unnamed project'}</button>)}
      </div>
    </section>}
    {record && form && <>
      <fieldset className="cognito-general-fields project-setup-fields" disabled={busy||uncertain||conflict||initializationLocked||!inspector}>
        <div className="project-setup-layout-pair">
          <section className="bid-edit-section project-setup-section" id="setup-section-basics">
            {sectionHeading('PROJECT','Project basics')}
            <div className="bid-edit-grid project-setup-basic-grid">
              {input('jobName','Project name','text',{className:'project-setup-span-full'})}
              {select('jobType','Project type',PROJECT_TYPES)}
              {select('purpose','Purpose',PURPOSES)}
              <div className="bid-edit-field project-setup-contract-type-preview"><span>Contract type</span><strong>LOI</strong></div>
            </div>
            <div className="cognito-general-buildings project-setup-buildings">
              <ProjectBuildingRows rows={buildingRows} editable={inspector}
                disabled={busy||uncertain||conflict||initializationLocked} onChange={changeBuildings}
                onCancel={()=>changeBuildings([])} />
              {buildingReview && <div className="bid-edit-message" role="status">
                <span>Previously saved count: {form.numberOfBuildings ?? 'not supplied'}. Use the listed buildings to update it.</span>
                <button type="button" className="secondary-button" onClick={()=>changeBuildings(buildingRows)}>Use listed buildings</button>
              </div>}
              {!buildingReview && !buildingsReadyForCreate(form) && <small className="cognito-general-note">Enter a name for each building before creating the project.</small>}
            </div>
          </section>
          <section className="bid-edit-section project-setup-section" id="setup-section-location">
            {sectionHeading('LOCATION','Location & schedule')}
            <div className="bid-edit-grid project-setup-location-grid">
              {input('streetAddress','Street address','text',{className:'project-setup-span-full'})}
              {input('city','City')}{input('state','State')}{input('postalCode','ZIP / postal code')}
              {input('anticipatedStartDate','Anticipated start','date')}
              {input('estimatedDurationMonths','Duration (months)','number')}
            </div>
          </section>
        </div>

        <section className="bid-edit-section project-setup-section project-setup-contract-section" id="setup-section-contract">
          {sectionHeading('CONTRACT','Contract & Administration')}
          <div className="bid-edit-grid project-setup-contract-grid">
            {input('contractAmount','Starting contract amount','text',{decimal:true})}
            {input('retentionPercent','Retention (%)','text',{decimal:true})}
            {input('bond','Bond')}{input('parcel','Parcel')}
          </div>
        </section>

        <section className="bid-edit-section project-setup-section project-setup-parties-section" id="setup-section-parties">
          {sectionHeading('PARTIES','Owner / Developer & General Contractor')}
          <div className="project-setup-parties-grid">
            <div className="project-setup-party-block">
              <h4>Owner / Developer</h4>
              <div className="bid-edit-grid project-setup-party-fields">
                {input('projectOwnerInfo.name','Owner / developer name','text',{className:'project-setup-span-full'})}
                {input('projectOwnerInfo.streetAddress','Street address','text',{className:'project-setup-span-full'})}
                {input('projectOwnerInfo.cityStateZip','City / state / ZIP')}
                {input('projectOwnerInfo.email','Email','email')}
              </div>
            </div>
            <div className="project-setup-party-block">
              <h4>General Contractor</h4>
              {awardedGcReference()}
              {directoryBusy && <p role="status" className="cognito-general-note">Loading verified references…</p>}
              {directoryError && <div role="alert" className="cognito-general-note">{directoryError}
                <button type="button" className="secondary-button" disabled={directoryBusy} onClick={()=>setDirectoryRetry(v=>v+1)}>Retry</button></div>}
              <div className="bid-edit-grid project-setup-party-fields">
                <div className="project-setup-span-full"><ProjectSetupIdentityPicker label="Selected GC" value={form.gcLookupId}
                  options={directory?.gcs||[]} disabled={!directory||directoryBusy}
                  onChange={value=>change('gcLookupId',value)}/></div>
                <div className="project-setup-span-full" aria-label="General Contractor contact information">
                  <DesignTeamContactDetails
                    contact={selectedForm140 ? {
                      email:selectedForm140.email,
                      address:[selectedForm140.streetAddress,selectedForm140.cityStateZip].filter(Boolean).join('\n'),
                    } : null}
                    showSource={false} />
                </div>
                {form140Error && <small role="status" className="project-setup-span-full">GC details unavailable.</small>}
              </div>
              {referenceError && <p role="alert" className="cognito-general-note">{referenceError}</p>}
            </div>
          </div>
        </section>

        <section className="bid-edit-section project-setup-section project-setup-design-section" id="setup-section-design">
          {sectionHeading('DESIGN','Design Team')}
          <div className="project-setup-design-grid">
            <div className="design-team-person-card">
              <ProjectSetupIdentityPicker label="Architect of record" value={form.architectLookupId}
                options={form206Directory?.architects||[]} unavailable={!form206Directory}
                disabled={busy||form206Busy} onChange={value=>change('architectLookupId',value)}
                help={form206Error?'Directory unavailable; existing draft selection unchanged.':''}/>
              <DesignTeamContactDetails
                contact={form206Directory?.architects?.find(row=>row.id===form.architectLookupId)||null}
                pending={form206Busy}
                source="Form 206 SQL mirror · shown for reference" />
            </div>
            <div className="design-team-person-card">
              <ProjectSetupIdentityPicker label="Structural engineer of record" value={form.structuralEngineerLookupId}
                options={form206Directory?.engineers||[]} unavailable={!form206Directory}
                disabled={busy||form206Busy} onChange={value=>change('structuralEngineerLookupId',value)}
                help={form206Error?'Directory unavailable; existing draft selection unchanged.':''}/>
              <DesignTeamContactDetails
                contact={form206Directory?.engineers?.find(row=>row.id===form.structuralEngineerLookupId)||null}
                pending={form206Busy}
                source="Form 206 SQL mirror · shown for reference" />
            </div>
          </div>
          {form206Error && <div className="design-team-directory-warning" role="status">
            <span>Form 206 contacts could not be loaded. Saved design identities are unchanged.</span>
            <button type="button" className="secondary-button" disabled={form206Busy}
              onClick={()=>setDirectoryRetry(value=>value+1)}>Retry contacts</button>
          </div>}
        </section>

        <div className="project-setup-layout-pair project-setup-teams-pair" id="setup-section-riggs">
          <section className="bid-edit-section project-setup-section">
            {sectionHeading('TEAM','Riggs Team')}
            <RiggsProjectTeam values={form} directory={directory} onChange={change}
              disabled={busy||uncertain||conflict||!inspector||directoryBusy}/>
          </section>
          <section className="bid-edit-section project-setup-section">
            {sectionHeading('TEAM','GC Team')}
            <GcProjectTeam value={form.gcContactInfo} savedValue={record.values.gcContactInfo}
              onChange={members=>change('gcContactInfo.teamMembers',members)}
              disabled={busy||uncertain||conflict||initializationLocked||!inspector}/>
          </section>
        </div>

        <section className="bid-edit-section project-setup-section" id="setup-section-field-team">
          {sectionHeading('STAFFING','Field Team','Select employees and save explicit start and end dates. Plans are not current assignments.')}
          <ProjectFieldTeam key={record.setupId} setupId={record.setupId} projectName={form.jobName||'Project setup draft'}
            anticipatedStart={form.anticipatedStartDate} duration={form.estimatedDurationMonths}
            canInspect={inspector} canSaveStaffing={author} explicitDates={true} onPlanState={setFieldTeamState}
            blocked={busy||uncertain||conflict||initializationLocked||createConfirm} reloadKey={record.revision}/>
          {legacyFieldTeam.length>0 && <div className="bid-edit-message" role="status">
            <strong>Review previous undated field team selections</strong>
            {legacyFieldTeam.map(p=><div key={`${p.role}:${p.eid}`}>{p.role}: {directory?.employees?.find(e=>e.id===p.eid)?.label||`EID ${p.eid}`}</div>)}
            <p>Save dated plans above for anyone you want to keep. Then explicitly remove these old selections. Saved plans are not removed.</p>
            <button type="button" className="secondary-button" disabled={!author||busy||uncertain||conflict||initializationLocked}
              onClick={()=>{if(window.confirm('Clear the old undated selections? Only the saved Field Team plans will be used.')){
                setForm(current=>({...current,superintendentEid:null,foremanEids:[]}));
                setTouched(previous=>new Set([...previous,'superintendentEid','foremanEids']));
              }}}>Clear old selections</button>
          </div>}
          {author&&!staffingReady&&!legacyFieldTeam.length&&<small role="status">Field Team readiness must be confirmed before Create Project. No plan is required if no field personnel are selected.</small>}
        </section>

        <section className="bid-edit-section project-setup-section project-setup-scope-section" id="setup-section-scope">
          {sectionHeading('SCOPE','Scope & Notes')}
          <div className="project-setup-scope-grid">
            <div className="project-setup-scope-column">
              <h4>Scope & requirements</h4>
              <div className="bid-edit-grid project-setup-requirements-grid">
                {yesNo('leed','LEED')}{yesNo('ndaRequired','NDA required')}
                {textarea('scope','Scope',{rows:5,className:'project-setup-span-full'})}
                {textarea('keywords','Job keywords',{rows:3,className:'project-setup-span-full'})}
              </div>

            </div>
            <div className="project-setup-scope-column project-setup-notes-section">
              <h4>Notes</h4>
              {textarea('comments','Project setup comments',{rows:8})}
              <div className="project-setup-source-notes">
                <details><summary>Original Bid Notes</summary>
                  <p className="bid-log-read-only-note project-setup-source-note-text">{record.originatingBid.notes || 'No bid notes recorded.'}</p>
                  <button type="button" className="secondary-button" disabled={!record.originatingBid.notes} onClick={()=>{
                    const notes=record.originatingBid.notes;const current=form.comments || '';
                    change('comments',current ? `${current}\n\n${notes}` : notes);
                  }}>Copy original Bid Notes into Comments</button>
                </details>
                <details><summary>Current Awarded Bid Notes</summary>
                  {referenceBusy && <p className="bid-log-read-only-note project-setup-source-note-text">Loading…</p>}
                  {reference && <><p className="bid-log-read-only-note project-setup-source-note-text">{reference.bidNotes || 'No notes in the current awarded-bid reference.'}</p>
                    <button type="button" className="secondary-button" disabled={!reference.bidNotes} onClick={()=>{
                      const notes=reference.bidNotes;const current=form.comments || '';
                      change('comments',current ? `${current}\n\n${notes}` : notes);
                    }}>Copy current Bid Notes into Comments</button></>}
                  {referenceError && <p role="alert" className="cognito-general-note">{referenceError}</p>}
                </details>
              </div>
            </div>
          </div>
        </section>
      </fieldset>
    </>}
  </FloatingEditorShell>
    <BidLogConfirmDialog open={createConfirm} title="Create Project"
      message={`Create ${record?.values?.jobName || 'this project'} from the saved draft? The project will move to Active Projects, and its group and folder will be provisioned.`}
      confirmLabel="Create Project" onCancel={()=>setCreateConfirm(false)} onConfirm={()=>void initialize()} />
  </>;
}
