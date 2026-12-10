import {amountPattern, decimalKey, supplierStatuses} from './contractReview.mjs';

export const clientStatuses = [...supplierStatuses.filter(status => status !== 'VOID'), 'No Contract Required'];
export const clientMilestones = [
  ['contractReceived', 'Contract received'],
  ['contractReviewedByPM', 'Reviewed by PM'],
  ['contractReviewedByContracts', 'Reviewed by Contracts'],
  ['contractReviewedByLeadership', 'Reviewed by leadership'],
  ['contractReturnedToClient', 'Returned to client'],
  ['editedContractReturnedToRiggs', 'Edited contract returned to Riggs'],
  ['editedContractReturnedToClient', 'Edited contract returned to client'],
  ['contractExecuted', 'Executed date'],
];
export const clientDates = [['contractStartDate', 'Contract start date'], ...clientMilestones];
const dateFields = new Set(clientDates.map(([name]) => name));

export function canEditClient(row) {
  return row?.canEditClient === true && row.awardClient === true && row.contractSide === 'CLIENT' &&
    row.identityChanged === false && Number.isSafeInteger(row.contractId) && row.contractId > 0 &&
    Number.isSafeInteger(row.revision) && row.revision > 0 && row.revision < 2147483647;
}

function validDate(value) {
  if (typeof value !== 'string' || value.length !== 10 || !/^\d{4}-\d\d-\d\d$/.test(value) || value.startsWith('0000')) return false;
  const date = new Date(value+'T00:00:00Z');
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0,10) === value;
}

function validValue(key, value) {
  if (key === 'contractStatus') return clientStatuses.includes(value);
  if (key === 'retention') return value === null || (typeof value==='string' && value.length>0 && value.length<=100 && value.trim()===value && !/[\x00-\x1f\x7f]/.test(value));
  if (key === 'contractAmount') return value === null || (typeof value === 'string' && amountPattern.test(value) && !/\s/.test(value));
  return dateFields.has(key) && (value === null || validDate(value));
}

export function validClientRequest(body) {
  return body != null && Object.keys(body).length === 3 && typeof body.requestId === 'string' &&
    /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(body.requestId) && body.requestId !== '00000000-0000-0000-0000-000000000000' &&
    Number.isSafeInteger(body.expectedRevision) && body.expectedRevision > 0 && body.expectedRevision < 2147483647 &&
    body.changes != null && typeof body.changes === 'object' && !Array.isArray(body.changes) &&
    Object.keys(body.changes).length > 0 && Object.entries(body.changes).every(([key,value]) => validValue(key,value));
}

export function clientEditRequest(row, edited, requestId) {
  if (!canEditClient(row)) throw Error('Reload the client contract to check edit access.');
  const changes = {};
  for (const [key, input] of Object.entries(edited)) {
    const value = input === '' ? null : input;
    if (!validValue(key,value)) {
      if (key === 'retention') throw Error('Enter the retention stated in the agreement, up to 100 characters, or clear it.');
      if (key === 'contractAmount') throw Error('Enter zero or a positive amount with up to 15 whole digits and 4 decimal places.');
      if (dateFields.has(key)) throw Error('Enter a valid date or leave the field blank to clear it.');
      throw Error('Choose a valid client contract status.');
    }
    const previous = row[key] ?? null;
    if (key === 'contractAmount' ? decimalKey(previous) !== decimalKey(value) : previous !== value) changes[key] = value;
  }
  if (!Object.keys(changes).length) throw Error('Change an agreement field before saving.');
  const body = {requestId,expectedRevision:row.revision,changes};
  if (!validClientRequest(body)) throw Error('Could not identify this contract request.');
  return body;
}
