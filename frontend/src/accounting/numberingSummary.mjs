// Presentation only. Never use this data to admit or authorize a job number.
export function summaryMatches(row,summary){
  return !!(row&&summary&&typeof summary.setupId==='string'&&typeof row.setupId==='string'&&
    summary.setupId.toLowerCase()===row.setupId.toLowerCase()&&summary.cognitoEntryId===row.cognitoEntryId&&
    Number.isSafeInteger(summary.entryVersion)&&summary.entryVersion>0&&summary.entryVersion===row.latestVerifiedVersion&&typeof summary.jobName==='string'&&summary.jobName.trim());
}
export function folderLink(path,name){
  if(typeof path!=='string'||typeof name!=='string'||!path.startsWith('/')||path.length>1024||/[\\\x00-\x1f\x7f]/.test(path))return null;
  const parts=path.slice(1).split('/');
  if(parts.some(p=>!p||p==='.'||p==='..')||parts.at(-1).toLowerCase()!==name.toLowerCase())return null;
  return 'https://www.dropbox.com/home/'+parts.map(encodeURIComponent).join('/');
}
export function projectMailLink(email){
  return typeof email==='string'&&/^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@riggscompanies\.com$/i.test(email)?'mailto:'+encodeURIComponent(email).replace('%40','@'):null;
}
export const contractType=flag=>flag===true?'Contract':flag===false?'LOI':'—';
