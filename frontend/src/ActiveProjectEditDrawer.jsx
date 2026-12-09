import {ActiveProjectEditorLayout,ActiveProjectHeaderControls,ActiveProjectFooter,ActiveProjectReferenceSections} from './ActiveProjectEditorSections.jsx';
import {OFFICE_ROLES,officeDescriptor,coreOfficeDescriptor,contactDescriptor,gcContacts,GC_ROLES} from './activeProjectTeamModel.mjs';
import ProjectBuildingRows from './ProjectBuildingRows.jsx';
import ProjectContractType from './ProjectContractType.jsx';
import ActiveProjectSection from './ActiveProjectSection.jsx';
import UnnumberedProjectEditor from './UnnumberedProjectEditor.jsx';
import {Field as JisField} from './ProjectEditorField.jsx';
import {atomicEnabled} from './numberedAtomicSave.mjs';
import useNumberedProjectJis from './useNumberedProjectJis.js';
import {useSupplierDocuments,SupplierDocumentCell} from './PendingSupplierDocuments.jsx';
import {referenceValue} from './unnumberedProjectEditor.mjs';
import {beginProjectBuildings} from './projectEditorLayout.mjs';
import {saveProjectEditLanes} from './projectEditorSave.mjs';
import {buildNumberedChanges,usesCoreDelta} from './numberedCore.mjs';
import {validateMetricEdits} from './projectMetricsEditor.mjs';
import {changedFields} from './activeProjectSave.js';
import ProjectMetricsFields from './ProjectMetricsFields.jsx';
import ProjectQuantitiesLayout from './ProjectQuantitiesLayout.jsx';
import ProjectReferenceContactCard from './ProjectReferenceContactCard.jsx';
import {isHiddenProject} from './projectVisibility.mjs';
import {notifyWriteAuthFailure} from './writeAuthRecovery.mjs';
import useGcReference from './useGcReference.js';
import {activeProjectGcContact} from './gcReference.js';
import DesignTeamContactDetails from './DesignTeamContactDetails.jsx';
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';

import ActiveProjectCognitoSections,{ReadField} from './ActiveProjectCognitoSections.jsx';
import ActiveProjectDesignTeam from './ActiveProjectDesignTeam.jsx';
import {validateForm206Directory} from './projectSetupAuthoring.mjs';
import FloatingEditorShell from './FloatingEditorShell.jsx';
import ActionToast from './ActionToast.jsx';
import ActiveProjectGeneralEditor from './ActiveProjectGeneralEditor.jsx';
import ActiveProjectSaveReview from './ActiveProjectSaveReview.jsx';
import ProjectFieldTeam from './ProjectFieldTeam.jsx';
import ActiveProjectAdditionalMembers from './ActiveProjectAdditionalMembers.jsx';
import ProjectExternalTeam from './ProjectExternalTeam.jsx';
import ProjectServiceBindings from './ProjectServiceBindings.jsx';
import ProjectTeamPopup from './ProjectTeamPopup.jsx';
import {foundationContractReference} from './projectFoundationReference.mjs';
import {ActiveProjectOfficeTeam,ActiveProjectGcTeam,ActiveProjectGcPicker} from './ActiveProjectTeamSections.jsx';
import useActiveProjectEditor from './useActiveProjectEditor.js';
import useActiveProjectMetrics from './useActiveProjectMetrics.js';


function requestErrorMessage(detail, fallback) {
  const messages = {
    active_project_not_found:
      'This active project could not be found.',
    job_not_found:
      'This active project could not be found.',
    job_person_not_assignable:
      'One of the selected Riggs team members is no longer assignable.',
    job_updates_disabled:
      'Active Project updates are currently disabled.',
    job_update_test_job_only:
      'Project editing unavailable.',
    invalid_active_project_update:
      'The project update was rejected because the submitted values were invalid.',
    data_api_unavailable:
      'Riggs data services are temporarily unavailable.',
    sql_capacity_unavailable:
      'Riggs data services are busy right now. Try again in a moment.',
    sql_unavailable:
      'Riggs data services are temporarily unavailable.',
  };

  return messages[detail] || detail || fallback;
}


async function requestJson(url, options = {}) {
  const response = await window.fetch(
    url,
    {
      credentials: 'same-origin',
      ...options,
      headers: {
        ...(options.body
          ? { 'Content-Type': 'application/json' }
          : {}),
        ...(options.headers || {}),
      },
    },
  );

  let payload = null;

  try {
    payload = await response.json();
  } catch {
    payload = null;
  }

  if (!response.ok) {
    const detail = payload?.detail;
    notifyWriteAuthFailure(response.status, detail, options.method);
    const error = new Error(
      requestErrorMessage(
        detail,
        'Unable to complete the Active Project request.',
      ),
    );
    error.status = response.status;
    error.detail = detail;
    throw error;
  }

  return payload;
}


function Field({
  label,
  hint = null,
  wide = false,
  children,
}) {
  return (
    <label
      className={
        wide
          ? 'bid-edit-field wide'
          : 'bid-edit-field'
      }
    >
      <span>{label}</span>
      {children}
      {hint && <small>{hint}</small>}
    </label>
  );
}



function money(value) {
  const number = Number(value);

  if (!Number.isFinite(number)) {
    return '—';
  }

  return new Intl.NumberFormat(
    'en-US',
    {
      style: 'currency',
      currency: 'USD',
      maximumFractionDigits: 0,
    },
  ).format(number);
}


export default function ActiveProjectEditDrawer(props) {
  const {jobListId, projectSummary, setupId, user, onClose, onSaved, onRefresh}=props;
  if (isHiddenProject({...projectSummary,jobListId:jobListId??projectSummary?.jobListId})) return null;
  if (setupId) return <UnnumberedProjectEditor key={`setup:${setupId}`} setupId={setupId} user={user} onLeave={onClose} onSaved={onSaved} onRefresh={onRefresh}/>;
  return jobListId ? <NumberedProjectEditDrawer key={`job:${jobListId}`} {...props}/> : null;
}

function NumberedProjectEditDrawer({
  jobListId,
  projectSummary = null,
  user,
  onClose,
  onSaved,
  onRefresh,
}) {
  const role = String(user?.appRole || '').toUpperCase();
  const canEdit = ['ADMIN','OPERATIONS','MANAGEMENT_ADMIN'].includes(role) && Number(jobListId) !== 24 && !projectSummary?.projectCompleted;
  const canEditMetrics = ['ADMIN','OPERATIONS','MANAGEMENT_ADMIN'].includes(role) && Number(jobListId) !== 24;
  const managementPreview = false; // management has explicit numbered-project authoring approval
  const canInspectChoices = canEdit || managementPreview;
  const { items: gcOptions, loading: gcOptionsLoading, error: gcOptionsError, refresh: retryGcOptions } = useGcReference(canInspectChoices);
  const { editor, state, dirty: hasUnsavedChanges, needsReview } = useActiveProjectEditor(jobListId, canEdit);
  const {editor: metricsEditor, state: metricsState, dirty: metricsDirty} = useActiveProjectMetrics(jobListId, canEditMetrics);
  const [combinedSaving, setCombinedSaving] = useState(false);
  const [combinedNotice,setCombinedNotice]=useState(null);
  const combinedSavingRef = useRef(false);
  const jis=useNumberedProjectJis(jobListId,canEdit,()=>onSaved?.());
  const [numberedDocumentBusy,setNumberedDocumentBusy]=useState(false);
  const numberedDocuments=useSupplierDocuments(Number(jobListId),jis.detail?.supplierDocuments,jis.detail?.entryVersion,setNumberedDocumentBusy);
  const coreOwned=usesCoreDelta(jis.detail);
  const nativeOwned=atomicEnabled(jis.detail)&&['NOT_LOADED','LOADED'].includes(jis.detail?.providerDetails);
  const nativeNeedsLegacy=nativeOwned&&jis.detail.providerDetails==='NOT_LOADED';
  const legacyCoreEditable=canEdit&&!!jis.detail&&!coreOwned&&!jis.loading&&!jis.review&&!jis.busy;
  const payload = state.project.snapshot;
  const form = state.project.draft;
  const loading = state.project.loading && !payload;
  const loadError = !payload ? state.project.error : null;
  const [externalDirty,setExternalDirty]=useState(false),[externalSaving,setExternalSaving]=useState(false);
  const [additionalSaving,setAdditionalSaving]=useState(false);
  const [teamSaving,setTeamSaving]=useState(false);
  const [refreshingProject,setRefreshingProject]=useState(false);
  const refreshInFlight=useRef(false);
  const [refreshCycle,setRefreshCycle]=useState(0);
  const saving = numberedDocumentBusy || refreshingProject || state.saving || metricsState.saving || combinedSaving || jis.busy || externalSaving || additionalSaving || teamSaving;
  const anyDirty = hasUnsavedChanges || metricsDirty || jis.dirty;
  const anyNeedsReview = needsReview || metricsState.unresolved || metricsState.conflict || jis.review;
  const [cognitoPayload, setCognitoPayload] = useState(null);
  const [cognitoLoading, setCognitoLoading] = useState(true);
  const [cognitoError, setCognitoError] = useState(null);
  const [gcPreviewName, setGcPreviewName] = useState(null);
  const [designDirectory, setDesignDirectory] = useState(null);
  const [designDirectoryLoading, setDesignDirectoryLoading] = useState(false);
  const [designDirectoryError, setDesignDirectoryError] = useState(false);
  const [designDirectoryRetry, setDesignDirectoryRetry] = useState(0);
  const [staffingPayload, setStaffingPayload] = useState(null);
  const [staffingLoading, setStaffingLoading] = useState(true);
  const [staffingError, setStaffingError] = useState(null);
  const [additionalDirty, setAdditionalDirty] = useState(false);
  const [referenceRefreshing, setReferenceRefreshing] = useState(false);
  const referenceRequest = useRef(null);
  const staffingRequest = useRef(null);
  const referenceEpoch = useRef(0);
  const notifiedRevision = useRef(0);
  const footerRef = useRef(null);
  const sectionsRef = useRef(null);
  const [toastBottom, setToastBottom] = useState(140);
  const onSavedRef = useRef(onSaved);
  onSavedRef.current = onSaved;

  useLayoutEffect(() => {
    const footer = footerRef.current;
    if (!footer) return undefined;
    const positionToast = () => setToastBottom(Math.max(16, window.innerHeight - footer.getBoundingClientRect().top + 12));
    positionToast();
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(positionToast);
    observer?.observe(footer);
    window.addEventListener('resize', positionToast);
    return () => { observer?.disconnect(); window.removeEventListener('resize', positionToast); };
  }, [Boolean(payload), jobListId]);

  const loadCognitoDetail = useCallback(async ({ quiet = false, fresh = false } = {}) => {
    if (!jobListId) return;
    referenceRequest.current?.abort();
    const controller = new AbortController();
    referenceRequest.current = controller;
    const generation = referenceEpoch.current;
    if (!quiet) { setCognitoLoading(true); setCognitoError(null); }
    else setReferenceRefreshing(true);
    let timedOut = false;
    const timeout = window.setTimeout(() => { timedOut = true; controller.abort(); }, 25000);
    try {
      const result = await requestJson(`/api/active-projects/${jobListId}/cognito-detail${fresh?'?fresh=true':''}`, {
        cache: 'no-store', signal: controller.signal,
      });
      if (controller.signal.aborted || generation !== referenceEpoch.current) return;
      if (Number(result?.jobListId) !== Number(jobListId)) throw new Error('Project information returned the wrong identity.');
      setCognitoPayload(result); setCognitoError(null);
    } catch (error) {
      if (generation === referenceEpoch.current && (!controller.signal.aborted || timedOut) && !quiet) {
        setCognitoError(timedOut ? 'Additional project information took too long to load.' : error.message || 'Unable to load additional project information.');
      }
    } finally {
      window.clearTimeout(timeout);
      if (generation === referenceEpoch.current && referenceRequest.current === controller) {
        setCognitoLoading(false); setReferenceRefreshing(false);
      }
    }
  }, [jobListId]);

  useEffect(() => { setGcPreviewName(null); }, [jobListId]);

  useEffect(() => {
    if (jis.loading || nativeNeedsLegacy || !canInspectChoices || !jobListId) {
      setDesignDirectory(null);
      setDesignDirectoryError(false);
      setDesignDirectoryLoading(false);
      return undefined;
    }
    const controller = new AbortController();
    setDesignDirectoryLoading(true);
    setDesignDirectoryError(false);
    requestJson('/api/project-setups/authoring/form206?projectEditor=true', {signal: controller.signal})
      .then(value => {
        if (!controller.signal.aborted) setDesignDirectory(validateForm206Directory(value));
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          setDesignDirectory(null);
          setDesignDirectoryError(true);
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setDesignDirectoryLoading(false);
      });
    return () => controller.abort();
  }, [canInspectChoices, jobListId, designDirectoryRetry, jis.loading, nativeNeedsLegacy]);

  useEffect(() => {
    referenceEpoch.current += 1;
    notifiedRevision.current = 0;
    setCognitoPayload(null); setCognitoError(null);
    if (!jis.loading && !nativeOwned) void loadCognitoDetail();
    else {setCognitoLoading(false);setReferenceRefreshing(false);}
    return () => { referenceEpoch.current += 1; referenceRequest.current?.abort(); };
  }, [loadCognitoDetail, jis.loading, nativeOwned]);

  const loadStaffing = useCallback(async () => {
    if (!jobListId) return;
    staffingRequest.current?.abort();
    const controller = new AbortController();
    staffingRequest.current = controller;
    setStaffingLoading(true);
    setStaffingError(null);
    try {
      const result = await requestJson(`/api/active-projects/${jobListId}/resource-schedule`, {
        cache: 'no-store',
        signal: controller.signal,
      });
      if (controller.signal.aborted) return;
      if (Number(result?.job?.jobListId) !== Number(jobListId)) {
        throw new Error('Field staffing returned the wrong project identity.');
      }
      setStaffingPayload(result);
    } catch (error) {
      if (!controller.signal.aborted) {
        setStaffingError(error?.message || 'Unable to load field staffing.');
      }
    } finally {
      if (!controller.signal.aborted && staffingRequest.current === controller) {
        setStaffingLoading(false);
      }
    }
  }, [jobListId]);

  useEffect(() => {
    setStaffingPayload(null);
    setStaffingError(null);
    void loadStaffing();
    return () => staffingRequest.current?.abort();
  }, [loadStaffing]);

  useEffect(() => {
    if (!state.refreshKey || state.saving) return undefined;
    if (notifiedRevision.current !== state.refreshKey) {
      notifiedRevision.current = state.refreshKey;
      // Refresh the directory independently: its failure must not replay a successful write.
      Promise.resolve().then(() => onSavedRef.current?.()).catch(() => {});
    }
    if(nativeOwned)return undefined;
    let cancelled = false;
    const timers = [];
    const delays = state.queued.length ? [0, 3000, 6000] : [0];
    async function run(index) {
      if (cancelled) return;
      await loadCognitoDetail({ quiet: true, fresh: true });
      if (!cancelled && index + 1 < delays.length) {
        timers.push(window.setTimeout(() => { void run(index + 1); }, delays[index + 1]));
      }
    }
    // Bounded reads of read-only reference sections only. Editable drafts are never overwritten.
    timers.push(window.setTimeout(() => { void run(0); }, 0));
    return () => { cancelled = true; timers.forEach(window.clearTimeout); referenceRequest.current?.abort(); };
  }, [state.refreshKey, state.saving, loadCognitoDetail, nativeOwned]);


  const jisFields=new Map((jis.detail?.fields||[]).map(field=>[field.key,field]));
  function jf(key,fallback=null,compact=false){
    const field=jisFields.get(key);
    return field?<JisField key={key} field={field} compact={compact} value={Object.hasOwn(jis.values,key)?jis.values[key]:referenceValue(field)} onChange={v=>jis.change(field,v)} onCancelBuildings={()=>jis.cancelBuildingEdit(field)} disabled={!jis.canEdit||saving}/>:fallback;
  }
  const buildingField=jisFields.get('buildingNames');
  const legacyBuildingRows=cognitoPayload?.generalInformation?.buildingNames;
  const buildingRows=buildingField?(Object.hasOwn(jis.values,'buildingNames')?jis.values.buildingNames:referenceValue(buildingField))
    :Array.isArray(legacyBuildingRows)&&legacyBuildingRows.some(row=>typeof row?.name==='string'&&row.name.trim())?legacyBuildingRows:undefined;
  const canAddBuildings=Boolean(buildingField?.editable&&jis.canEdit&&!saving);
  function addBuildings(){if(canAddBuildings){const rows=beginProjectBuildings(buildingRows);if(rows)jis.change(buildingField,rows);}}
  function designContactCard(key,label,emailKey,addressKeys){
    const field=jisFields.get(key);
    if(!field)return null;
    const selectedId=Object.hasOwn(jis.values,key)?jis.values[key]:referenceValue(field);
    return <ProjectReferenceContactCard key={key} field={field} selectedId={selectedId} fields={jisFields}
      emailKey={emailKey} addressKeys={addressKeys} directories={designDirectory||{}}
      lookup={<JisField field={{...field,label}} value={selectedId} onChange={v=>jis.change(field,v)} disabled={!jis.canEdit||saving}/>}/>;
  }
  function updateField(name, value) { if(legacyCoreEditable)editor.edit('project', name, value); }
  const loadDetail = () => editor.load('project');

  async function refreshProject(){
    if(refreshInFlight.current||saving||state.project.loading||jis.loading)return;
    if((anyDirty||anyNeedsReview||additionalDirty||externalDirty)&&!window.confirm('Refresh the project and discard unsaved local changes? Saved changes will remain saved.'))return;
    refreshInFlight.current=true;setRefreshingProject(true);
    try{
      // Do not discard uncertain core values: its existing load/merge routine
      // reconciles them. Ordinary local changes may be discarded after consent.
      if(!needsReview)editor.discard();
      setCombinedNotice(null);
      jis.reload();setRefreshCycle(x=>x+1);setDesignDirectoryRetry(x=>x+1);
      await Promise.all([editor.load('project'),metricsEditor.load({force:true}),...(!nativeOwned?[loadCognitoDetail({fresh:true})]:[]),loadStaffing(),...(canInspectChoices?[retryGcOptions()]:[]),Promise.resolve().then(()=>onRefresh?.()).catch(()=>{})]);
    }finally{refreshInFlight.current=false;setRefreshingProject(false);}
  }

  async function saveChanges() {
    if (refreshInFlight.current || combinedSavingRef.current || saving || anyNeedsReview || jis.loading || (!canEdit && !canEditMetrics)) return;
    // Validate all local lanes before sending the first mutation. The controllers
    // retain their authoritative fresh-read / revision checks and recovery.
    try {
      if(metricsDirty)validateMetricEdits(metricsState.snapshot,metricsState.draft);
      if(jis.dirty){if(!jis.canEdit)throw Error('Supplemental information is not currently editable. Refresh to review.');buildNumberedChanges(jis.detail,jis.values);}
      if(hasUnsavedChanges){if(!legacyCoreEditable)throw Error('Project authority changed. Refresh before saving old core edits.');const error=editor.validateDraft();if(error)throw Error(error);}
    }catch(error){setCombinedNotice({type:'error',message:error.message});return;}
    combinedSavingRef.current = true;
    setCombinedSaving(true);setCombinedNotice(null);
    try {
      const result=await saveProjectEditLanes({metricsDirty,fieldsDirty:jis.dirty,coreDirty:hasUnsavedChanges,
        saveMetrics:async()=>{const ok=await metricsEditor.save();if(ok)Promise.resolve().then(()=>onSavedRef.current?.()).catch(()=>{});return ok;},
        saveFields:()=>jis.save(),saveCore:async()=>{
          await editor.save();
          const next=editor.getSnapshot();
          const verified=!next.conflicts.length&&!next.project.unresolved&&!next.general.unresolved&&
            !['project','general'].some(section=>changedFields(section,next[section].base,next[section].draft).length);
          if(verified)jis.reload();
          return verified;
        }});
      const labels={metrics:'Project quantities',fields:coreOwned?'SQL and supplemental project information':'Supplemental project information',core:'Core project details'};
      const coreState=editor.getSnapshot();
      if(!result.ok)setCombinedNotice({type:'error',message:`${result.saved.length?result.saved.map(k=>labels[k]).join(' and ')+' saved. ':''}${labels[result.failed]} could not be confirmed. Review before saving again. Later lanes were not sent.`});
      else if(result.saved.length)setCombinedNotice({type:'success',message:result.saved.includes('core')&&coreState.notice?.message?coreState.notice.message:'Changes saved.'});
    } finally {
      combinedSavingRef.current = false;
      setCombinedSaving(false);
    }
  }

  function requestClose() {
    if (saving||refreshInFlight.current) return;
    if ((anyDirty || anyNeedsReview || additionalDirty || externalDirty) && !window.confirm('Leave this project and discard unsaved edits? Saved changes are not undone.')) return;
    onClose();
  }

  function discardChanges() {
    if (saving || refreshInFlight.current || metricsState.unresolved) return;
    if (!window.confirm('Discard all unsaved edits? Changes that already saved will stay saved.')) return;
    editor.discard();
    setCombinedNotice(null);metricsEditor.discard();
    jis.discard();
  }

  function reloadMetrics() {
    if (saving) return;
    if ((metricsDirty || metricsState.unresolved || metricsState.conflict)
      && !window.confirm('Reload saved quantities? Your unsaved quantity edits will be replaced. No write will be repeated.')) return;
    void metricsEditor.load({force: true});
  }

  if (!jobListId || isHiddenProject(payload?.job)) {
    return null;
  }

  const job = payload?.job || {};
  const foundationReference = foundationContractReference(projectSummary, jobListId);
  const lookups = payload?.lookups || {};
  const people = Array.isArray(lookups.people)
    ? lookups.people
    : [];
  const jobTypes = Array.isArray(lookups.jobTypes)
    ? lookups.jobTypes
    : [];
  const purposes = Array.isArray(lookups.purposes)
    ? lookups.purposes
    : [];
  // Management choices remain local-only; ADMIN continues through the existing
  // typed project editor. Never save preview GC text as an identity.
  const displayGcName = managementPreview && gcPreviewName !== null
    ? gcPreviewName : (form?.gc || '');
  const isGcPreview = managementPreview && gcPreviewName !== null
    && gcPreviewName !== (form?.gc || '');
  const gcContact = activeProjectGcContact({
    selectedName: displayGcName,
    savedName: form?.gc,
    options: gcOptions,
    cognito: cognitoPayload?.generalContractor,
  });

  const jisValue=key=>{const field=jisFields.get(key);return field?(Object.hasOwn(jis.values,key)?jis.values[key]:referenceValue(field)):undefined;};
  const officeRoles=OFFICE_ROLES.map(role=>{
    if(!coreOwned&&role.key!=='surveyorITUserId')return coreOfficeDescriptor(role,form,people,job,legacyCoreEditable);
    const descriptor=officeDescriptor(role,jisFields.get(role.key),jisValue(role.key),jis.canEdit);
    if(coreOwned&&role.key!=='surveyorITUserId'){
      const eligible=new Set(people.filter(p=>String(p?.projectRole||'').toUpperCase()===role.role).map(p=>Number(p.sharePointId)));
      descriptor.options=descriptor.options.filter(o=>eligible.has(o.id));
      if(!descriptor.options.length)descriptor.canEdit=false;
    }
    if(!jisFields.has(role.key))descriptor.currentLabel=cognitoPayload?.riggsStartup?.surveyor?.label||'';
    return descriptor;
  });
  const legacyContact={...cognitoPayload?.gcProjectManagement,...cognitoPayload?.gcSuperintendent};
  const legacyContactKey={gcPmOffice:'gcpmOffice',gcPmMobile:'gcpmMobile',gcPmEmail:'gcpmEmail',gcSuperName:'gcSuperName',gcSuperMobile:'gcSuperMobile',gcSuperEmail:'gcSuperEmail'};
  const contacts=gcContacts(Object.fromEntries(GC_ROLES.flatMap(role=>role.keys).map(key=>[key,key==='gcPmName'&&!coreOwned
    ? {key,value:form?.gcpm??'',canEdit:legacyCoreEditable&&!saving,canClear:true}
    : contactDescriptor(jisFields.get(key),jisFields.has(key)?jisValue(key):legacyContact[legacyContactKey[key]],jis.canEdit&&!saving,key)])));
  function changeOfficeRole(key,value){
    if(saving)return;
    if(coreOwned||key==='surveyorITUserId'){const field=jisFields.get(key);if(field)jis.change(field,value);}
    else if(canEdit)updateField(key,value);
  }
  function changeContacts(changes){
    if(saving)return;
    if(coreOwned){jis.changeMany(changes);return;}
    const {gcPmName,...supplemental}=changes;
    if(Object.hasOwn(changes,'gcPmName')&&!canEdit)return;
    if(Object.keys(supplemental).length&&(!jis.canEdit||Object.keys(supplemental).some(key=>!jisFields.get(key)?.editable)))return;
    if(Object.keys(supplemental).length)jis.changeMany(supplemental);
    if(Object.hasOwn(changes,'gcPmName'))updateField('gcpm',gcPmName);
  }

  return (
    <FloatingEditorShell
      eyebrow={
        job.projectCompleted || projectSummary?.projectCompleted
          ? (canEdit ? 'COMPLETED PROJECT · EDIT PROJECT' : 'COMPLETED PROJECT · VIEW PROJECT')
          : (canEdit ? 'ACTIVE PROJECT' : (canEditMetrics ? 'ACTIVE PROJECT · METRICS' : 'ACTIVE PROJECT · VIEW ONLY'))
      }
      title={(coreOwned?jis.detail.jobName:job.jobName) || projectSummary?.jobName || 'Loading project…'}
      subtitle={job.jobNumber ? `Job #${job.jobNumber}` : 'Job number unavailable'}
      backLabel="Back to Projects"
      onClose={requestClose}
      saving={saving}
      className={`bid-log-edit-drawer active-project-edit-drawer project-setup-editor${managementPreview ? ' management-admin-project-drawer' : ''}`}
      bodyClassName="bid-log-edit-body project-setup-body"
      scrollSurface
      headerActions={!loading&&!loadError&&payload&&form?<ActiveProjectHeaderControls rootRef={sectionsRef} onRefresh={refreshProject} busy={refreshingProject} disabled={saving||cognitoLoading||referenceRefreshing||jis.loading||state.project.loading}/>:null}
      footer={(canEdit || canEditMetrics) && !loading && !loadError && payload && form?<ActiveProjectFooter footerRef={footerRef} saving={saving} dirty={anyDirty} teamDirty={additionalDirty||externalDirty} review={anyNeedsReview} phase={state.phase}
        canDiscard={!saving&&!refreshingProject&&!metricsState.unresolved&&(anyDirty||state.conflicts.length>0)}
        canSave={!saving&&!refreshingProject&&!anyNeedsReview&&anyDirty&&!state.project.loading&&!state.general.loading&&!jis.loading&&(!metricsDirty||!!metricsState.snapshot)}
        onDiscard={discardChanges} onSave={saveChanges}/>:null}
    >
          {loading && (
            <div className="bid-edit-message">
              Loading latest project values…
            </div>
          )}

          {loadError && (
            <div className="bid-edit-message error">
              <span>{loadError}</span>
              <button
                type="button"
                className="secondary-button"
                onClick={loadDetail}
              >
                Retry
              </button>
            </div>
          )}

          {!loading && !loadError && payload && form && (
            <>
              {managementPreview ? (
                <div className="management-preview-notice management-preview-drawer-notice" role="note">
                  <strong>{canEditMetrics ? 'PROJECT REVIEW' : 'VIEW ONLY'}</strong>
                  <span>Project Metrics can be edited when available. Other project fields remain view only.</span>
                </div>
              ) : !canEdit ? (
                <div className="bid-edit-message">
                  {canEditMetrics ? 'Project Metrics editable; other fields are view only.' : 'View only.'}
                </div>
              ) : null}

              <ActionToast message={combinedNotice?.message || metricsState.notice || state.notice?.message} type={combinedNotice?.type || (metricsState.notice ? 'success' : (state.notice?.type || 'success'))} style={{ bottom: toastBottom }}
                onDismiss={() => {setCombinedNotice(null);editor.dismissNotice(); metricsEditor.dismissNotice();}} />
              <ActiveProjectSaveReview state={state} editor={editor} />
              {jis.error&&<div className="bid-edit-message error" role="alert">{jis.error} {jis.receiptPending&&<button type="button" className="secondary-button" disabled={saving} onClick={()=>jis.checkReceipt()}>Check save receipt</button>} <button type="button" className="secondary-button" disabled={saving} onClick={()=>{if(!jis.dirty||window.confirm('Discard local project information changes?'))jis.reload();}}>Reload information</button></div>}
              {jis.loading&&<small role="status">Loading editable project information…</small>}
              {jis.detail?.providerDetails==='NOT_LOADED'&&<small role="status">SQL project values loaded. Legacy-only details and dependent editing require a provider refresh. <button type="button" className="secondary-button" disabled={saving||jis.dirty||jis.receiptPending} onClick={()=>jis.reload()}>Load legacy details</button></small>}
              {jis.notice&&jis.detail?.holdReason!=='SYNC_PENDING'&&<small role="status">{jis.notice}</small>}
              {jis.detail?.holdReason==='SYNC_PENDING'&&<small role="status">{atomicEnabled(jis.detail)?(jis.canEdit?'Saved to SQL · Syncing to legacy systems. Ordinary fields remain editable; dependent fields are temporarily locked.':'Project information saved to SQL. Compatibility sync pending.'):'Project sync in progress. Refresh when it finishes to edit project information.'}</small>}

              {jis.detail?.holdReason==='REFRESH_REQUIRED'&&<small role="status">{atomicEnabled(jis.detail)?'SQL save confirmed. Refreshing current project information; refresh manually if needed.':'SQL changes saved. Refresh project information before another edit.'}</small>}
              {jis.detail?.holdReason==='OPERATION_REVIEW'&&<small role="status">Project synchronization requires review. Reload after resolution.</small>}
              <ActiveProjectEditorLayout rootRef={sectionsRef}
                basics={<ActiveProjectSection sectionId="basics" kicker="PROJECT" title="Project basics" className="bid-edit-section" initiallyOpen>
                  <div className="bid-edit-grid active-project-core-grid">
                    {coreOwned?jf("jobName"):(<Field label="Project Name"><input type="text" value={form.jobName}
                      disabled={!legacyCoreEditable || saving} onChange={event=>updateField('jobName',event.target.value)}/></Field>)}
                    {coreOwned?jf("jobType"):(<Field label="Project Type"><select value={form.jobType}
                      disabled={!legacyCoreEditable || saving} onChange={event=>updateField('jobType',event.target.value)}>
                      <option value="">Select…</option>{[...new Set([...jobTypes,form.jobType].filter(Boolean))].map(value=><option key={value} value={value}>{value}</option>)}</select></Field>)}
                    {coreOwned?jf("purpose"):(<Field label="Purpose"><select value={form.purpose}
                      disabled={!legacyCoreEditable || saving} onChange={event=>updateField('purpose',event.target.value)}>
                      <option value="">Select…</option>{[...new Set([...purposes,form.purpose].filter(Boolean))].map(value=><option key={value} value={value}>{value}</option>)}</select></Field>)}
                    {jf("contractFlag",<ProjectContractType value={cognitoPayload?.contract}/>)}
                  </div>

                </ActiveProjectSection>}
                location={<ActiveProjectSection sectionId="location" kicker="LOCATION" title="Location & schedule" className="bid-edit-section" initiallyOpen>
                  <div className="bid-edit-grid active-project-location-grid">
                    {coreOwned?jf("streetAddress"):(<Field label="Street Address"><input type="text" value={form.streetAddress}
                      disabled={!legacyCoreEditable || saving} onChange={event=>updateField('streetAddress',event.target.value)}/></Field>)}
                    {coreOwned?jf("cityStateZip"):(<Field label="City / State / ZIP"><input type="text" value={form.cityStateZip}
                      disabled={!legacyCoreEditable || saving} onChange={event=>updateField('cityStateZip',event.target.value)}/></Field>)}
                    {coreOwned?jf("anticipatedStartDate"):(<Field label="Anticipated Start"><input type="date" value={form.anticipatedStartDate}
                      disabled={!legacyCoreEditable || saving} onChange={event=>updateField('anticipatedStartDate',event.target.value)}/></Field>)}
                    {jf("estimatedDurationMonths",<ReadField label="Estimated duration (months)" value={cognitoPayload?.riggsStartup?.estimatedDuration}/>)}
                    {coreOwned&&["plannedStartDate","plannedEndDate","scheduleNotes"].map(key=>jf(key))}
                  </div>
                </ActiveProjectSection>}
                quantities={<ProjectQuantitiesLayout rows={buildingRows} canAdd={canAddBuildings} editing={Object.hasOwn(jis.values,"buildingNames")} onAdd={addBuildings}
                metrics={<ActiveProjectSection sectionId="metrics" kicker="METRICS" title="Project Metrics" className="bid-edit-section" initiallyOpen>
                  <ProjectMetricsFields state={metricsState} editor={metricsEditor} canEdit={canEditMetrics} blocked={saving}
                    reference={{squareFootage:projectSummary?.squareFootage,cubicYards:projectSummary?.cubicYards}} onReload={reloadMetrics}/>
              </ActiveProjectSection>}
                commercial={<ActiveProjectSection sectionId="admin" kicker="ADMINISTRATION" title="Contract & Financial Details" className="bid-edit-section active-project-admin-section" initiallyOpen>
                    <div className="bid-edit-grid two-column active-project-admin-grid">
                      {coreOwned?jf("retention"):(<Field label="Retention"><span className="project-value-affix suffix">{!String(form.retention??'').trim().endsWith('%')&&<span aria-hidden="true">%</span>}<input type="text" value={form.retention}
                        disabled={!legacyCoreEditable || saving} onChange={event=>updateField('retention',event.target.value)}/></span></Field>)}
                      <div className="project-contract-comparison">
                        {jf("operationalContractAmount",<ReadField label="JIS contract amount (not Foundation total)" value={cognitoPayload?.contractsAndAdministration?.contractAmount==null?null:money(cognitoPayload.contractsAndAdministration.contractAmount)}/>)}
                        <small className="project-foundation-reference">{foundationReference.label}: {foundationReference.amount==null?'Not available':money(foundationReference.amount)}</small>
                      </div>
                      {jf("bond",<ReadField label="Bond" value={cognitoPayload?.contractsAndAdministration?.bond}/>)}
                      {jf("parcel",<ReadField label="Parcel" value={cognitoPayload?.contractsAndAdministration?.parcel}/>)}
                      {nativeOwned?jf("ohp"): <ReadField label="OH&P" value={cognitoPayload?.contractsAndAdministration?.ohp}/>}
                      {nativeOwned?jf("lender"): <ReadField label="Lender" value={cognitoPayload?.lenderInformation?.lender}/>}
                      {nativeOwned?jf("lenderStreet"): <ReadField label="Lender street" value={cognitoPayload?.lenderInformation?.lenderStreet}/>}
                      {nativeOwned?jf("lenderCityStateZip"): <ReadField label="Lender city / state / ZIP" value={cognitoPayload?.lenderInformation?.lenderCityStateZip}/>}
                    </div>
                  </ActiveProjectSection>}
                buildings={<ActiveProjectSection sectionId="buildings" kicker="BUILDINGS" title="Buildings" initiallyOpen>
                  {jf("buildingNames",<ProjectBuildingRows rows={cognitoPayload?.generalInformation?.buildingNames}/>)}
                </ActiveProjectSection>}/>}
                parties={<ActiveProjectSection sectionId="parties" kicker="PARTIES" title="Owner / Developer & General Contractor" className="bid-edit-section active-project-parties-section" initiallyOpen>
                <div className="active-project-parties-grid">
                  <div className="active-project-party-block"><h4>Owner / Developer</h4>
                    <div className="bid-edit-grid two-column">
                      {['ownerName','ownerEmail','ownerStreetAddress','ownerCityStateZip'].map(key=>jf(key,<ReadField key={key} label={key} value={cognitoPayload?.owner?.[key]}/>))}
                    </div>

                  </div>
                  <div className="active-project-party-block"><h4>General Contractor</h4>
                    {coreOwned?<ProjectReferenceContactCard field={jisFields.get("gcLookupId")} selectedId={jisValue("gcLookupId")} fields={jisFields} emailKey="gcEmail" addressKeys={["gcStreetAddress","gcCityStateZip"]} directories={{gcs:gcOptions}} lookup={<ActiveProjectGcPicker value={jisValue("gcLookupId")} lookupOptions={jisFields.get("gcLookupId")?.options||[]} currentLabel={jisFields.get("gcLookupId")?.value||""} options={gcOptions} loading={gcOptionsLoading} error={gcOptionsError} disabled={!jis.canEdit||!jisFields.get("gcLookupId")?.editable||saving} onChange={v=>jis.change(jisFields.get("gcLookupId"),v)} onRetry={retryGcOptions}/>}/>:<div className="design-team-person-card">
                      <ActiveProjectGcPicker value={displayGcName} options={gcOptions}
                        loading={gcOptionsLoading} error={gcOptionsError} disabled={!legacyCoreEditable||saving}
                        onChange={value=>managementPreview ? setGcPreviewName(value) : updateField('gc',value)}
                        onRetry={retryGcOptions} previewing={isGcPreview}/>
                      <DesignTeamContactDetails
                        contact={gcContact} showSource={false}/>
                      {isGcPreview && <div className="design-team-preview-warning" role="status">
                        <strong>Not saved · Preview only</strong>
                        <button type="button" className="secondary-button" onClick={()=>setGcPreviewName(null)}>Revert</button>
                      </div>}
                    </div>}
                  </div>
                </div>
              </ActiveProjectSection>}
                design={<ActiveProjectSection sectionId="design" kicker="DESIGN" title="Design Team" className="bid-edit-section active-project-design-section" initiallyOpen>
                {jis.detail?<div className="design-team-section"><div className="project-setup-design-grid">
                  {designContactCard('architectLookupId','Architect of record','architectEmail',['architectAddress'])}
                  {designContactCard('structuralEngineerLookupId','Structural engineer of record','structuralEngineerEmail',['structuralEngineerAddress'])}
                </div></div>:<ActiveProjectDesignTeam
                  key={jobListId}
                  architect={{id:cognitoPayload?.architectOfRecord?.aorName?.id,
                    label:cognitoPayload?.architectOfRecord?.aorName?.label,
                    email:cognitoPayload?.architectOfRecord?.aorEmail,
                    address:cognitoPayload?.architectOfRecord?.aorAddress}}
                  engineer={{id:cognitoPayload?.structuralEngineerOfRecord?.seorName?.id,
                    label:cognitoPayload?.structuralEngineerOfRecord?.seorName?.label,
                    email:cognitoPayload?.structuralEngineerOfRecord?.seorEmail,
                    address:cognitoPayload?.structuralEngineerOfRecord?.seorAddress}}
                  directory={designDirectory}
                  directoryLoading={designDirectoryLoading}
                  directoryError={designDirectoryError}
                  onRetry={() => setDesignDirectoryRetry(value => value + 1)}
                  editable={false}/>}
              </ActiveProjectSection>}
                riggs={<ActiveProjectSection sectionId="riggs" kicker="TEAM" title="Riggs Team" className="bid-edit-section" initiallyOpen>
                  <ActiveProjectOfficeTeam roles={officeRoles} onChange={changeOfficeRole} disabled={saving}/>
                </ActiveProjectSection>}
                gc={<ActiveProjectSection sectionId="gc" kicker="TEAM" title="GC Team" className="bid-edit-section" initiallyOpen>
                  <ActiveProjectGcTeam contacts={contacts} onChange={changeContacts} disabled={saving} complete={!!jis.detail||!!cognitoPayload}/>
                </ActiveProjectSection>}
                staffing={<ActiveProjectSection sectionId="fieldTeam" kicker="TEAM" title="Field Team" initiallyOpen>
                <ProjectFieldTeam jobListId={jobListId} projectName={job.jobName}
                  anticipatedStart={coreOwned?jis.detail.coreAuthority.values.anticipatedStartDate:job.anticipatedStartDate} duration={coreOwned?jis.detail.coreAuthority.values.estimatedDurationMonths:cognitoPayload?.riggsStartup?.estimatedDuration}
                  payload={staffingPayload} loading={staffingLoading} error={staffingError} onRetry={loadStaffing}
                  canInspect={canInspectChoices} canSaveStaffing={canEdit} reloadKey={refreshCycle} blocked={saving}/>
              </ActiveProjectSection>}
                additional={<ActiveProjectSection sectionId="additionalMembers" kicker="TEAM" title="Additional Team" initiallyOpen>
                <ProjectTeamPopup projectName={job.jobName} internalAvailable={canEdit}
                  canEdit={canEdit} blocked={saving} internalDirty={additionalDirty} externalDirty={externalDirty}
                  internalSaving={additionalSaving} externalSaving={externalSaving} onCombinedSavingChange={setTeamSaving}
                  internal={<ActiveProjectAdditionalMembers jobListId={jobListId} canEdit={canEdit}
                    blocked={refreshingProject||state.saving||metricsState.saving||combinedSaving||jis.busy||externalSaving} reloadKey={refreshCycle}
                    onDirtyChange={setAdditionalDirty} onSavingChange={setAdditionalSaving} onSaved={()=>onSavedRef.current?.()}/>}
                  external={<ProjectExternalTeam jobListId={jobListId} canEdit={canEdit}
                    blocked={refreshingProject||state.saving||metricsState.saving||combinedSaving||jis.busy||additionalSaving} reloadKey={refreshCycle}
                    onDirtyChange={setExternalDirty} onSavingChange={setExternalSaving}/>}/>
              </ActiveProjectSection>}
                scope={<ActiveProjectSection sectionId="scope" kicker="SCOPE" title="Scope & Notes" className="bid-edit-section active-project-scope-section" initiallyOpen>
                {jis.detail?<div className="active-project-scope-grid"><div className="active-project-scope-column"><h4>Scope & requirements</h4>{jf("scope")}<div className="active-project-scope-flags">{jf("leed")}{jf("ndaRequired")}</div></div><div className="active-project-scope-column"><h4>Notes</h4>{jf("comments")}</div></div>:<div className="active-project-scope-grid">
                  <div className="active-project-scope-column"><h4>Scope & requirements</h4>
                    <div className="active-project-readonly-field"><span>Scope</span>
                      <strong>{cognitoPayload?.generalInformation?.scope||'—'}</strong></div>
                    <div className="active-project-scope-flags">
                      <div className="active-project-readonly-field"><span>LEED</span><strong>{cognitoPayload?.generalInformation?.leed===true?'Yes':cognitoPayload?.generalInformation?.leed===false?'No':'—'}</strong></div>
                      <div className="active-project-readonly-field"><span>NDA Required</span><strong>{cognitoPayload?.generalInformation?.ndaRequired===true?'Yes':cognitoPayload?.generalInformation?.ndaRequired===false?'No':'—'}</strong></div>
                    </div>
                  </div>
                  <div className="active-project-scope-column"><h4>Notes</h4>
                    <div className="active-project-readonly-field"><span>Project notes</span>
                      <strong>{cognitoPayload?.riggsStartup?.comments||'—'}</strong></div>
                  </div>
                </div>}
              </ActiveProjectSection>}
                reference={<>
{referenceRefreshing && <p className="project-reference-refresh-note" role="status">Refreshing details…</p>}
                {jis.detail?<>
                  <ActiveProjectReferenceSections fields={jis.detail.fields} renderField={(key,compact=false)=>key.endsWith('Files')&&numberedDocuments.available?<SupplierDocumentCell key={key} setupId={Number(jobListId)} category={key} model={numberedDocuments} blocked={!canEdit||saving||anyDirty||anyNeedsReview||additionalDirty||externalDirty||jis.loading} legacyMetadata={jisFields.get(key)?.value}/>:jf(key,null,compact)}/>
                  <ActiveProjectSection sectionId="services" kicker="INFORMATION" title="Project Information" className="bid-edit-section" initiallyOpen><ProjectServiceBindings detail={jis.detail}/></ActiveProjectSection>
                </>:<ActiveProjectCognitoSections compact payload={cognitoPayload}
                  loading={cognitoLoading} error={cognitoError}
                  onRetry={() => loadCognitoDetail({fresh:true})} jobListId={jobListId}/>}
                {job.entryLink && <a className="active-project-source-link" href={job.entryLink}
                  target="_blank" rel="noreferrer">Open original Cognito entry ↗</a>}
</>}/>
            </>
          )}
    </FloatingEditorShell>
  );
}
