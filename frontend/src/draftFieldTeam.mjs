import {validateStaffing} from './setupStaffing.mjs';
import {validWindow} from './fieldTeamAvailability.mjs';

// Legacy undated selections must be explicitly disposed, never silently dropped.
export function legacyDraftFieldTeam(values={}) {
  return [
    ...(values.superintendentEid==null?[]:[{role:'Superintendent',eid:values.superintendentEid}]),
    ...(Array.isArray(values.foremanEids)?values.foremanEids.map(eid=>({role:'Foreman',eid})):[]),
  ];
}
export function draftFieldTeamReady({setupId,values,state}) {
  if (!setupId || !values || !state || state.loading || state.error || state.dialogOpen ||
      legacyDraftFieldTeam(values).length || !state.snapshot) return false;
  try {
    const snapshot=validateStaffing(state.snapshot,setupId);
    return snapshot.canEdit && snapshot.plans.every(p=>p.eligible===true &&
      p.status==='PLANNED' && validWindow(p.effectiveStartDate,p.effectiveEndDate));
  } catch { return false; }
}
