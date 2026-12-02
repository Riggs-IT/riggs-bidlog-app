const validMonths=n=>Number.isSafeInteger(n)&&n>=1&&n<=120;
const validToken=t=>typeof t==='string'&&/^[a-f0-9]{16}$/i.test(t);
export function splitNumberedDuration(detail,changes){
  if(detail.durationAuthority===undefined||!Object.hasOwn(changes,'estimatedDurationMonths'))return {provider:changes,duration:null};
  const authority=detail.durationAuthority;
  if(authority?.mode!=='SQL'||!validToken(authority.expectedForecastRowVersion)||!(authority.value===null||validMonths(authority.value))||!validMonths(changes.estimatedDurationMonths))throw Error('Refresh the project before editing duration.');
  const {estimatedDurationMonths,...provider}=changes;
  return {provider,duration:{action:'duration',expectedEntryId:detail.cognitoEntryId,expectedJobNumber:detail.jobNumber,expectedDurationMonths:authority.value,expectedForecastRowVersion:authority.expectedForecastRowVersion,estimatedDurationMonths}};
}
export function acceptNumberedDuration(detail,command,result){
  const updated=command.estimatedDurationMonths!==command.expectedDurationMonths;
  if(result?.status!=='ok'||result.jobListId!==detail.jobListId||result.jobNumber!==command.expectedJobNumber||result.cognitoEntryId!==command.expectedEntryId||result.estimatedDurationMonths!==command.estimatedDurationMonths||result.action!==(updated?'duration_updated':'duration_no_change')||!validToken(result.forecastRowVersion)||((result.forecastRowVersion.toLowerCase()!==command.expectedForecastRowVersion.toLowerCase())!==updated)||!Array.isArray(result.queuedSync)|| (updated?result.queuedSync.length!==2||!result.queuedSync.includes('COGNITO')||!result.queuedSync.includes('SHAREPOINT'):result.queuedSync.length!==0))throw Error('Duration save receipt could not be confirmed.');
  return {...detail,durationAuthority:{mode:'SQL',value:result.estimatedDurationMonths,expectedForecastRowVersion:result.forecastRowVersion},
    ...(updated?{holdReason:'SYNC_PENDING',writeEnabled:false}:{}),fields:detail.fields.map(f=>({...f,...(f.key==='estimatedDurationMonths'?{value:result.estimatedDurationMonths}:{}),...(updated?{editable:false}:{})}))};
}
