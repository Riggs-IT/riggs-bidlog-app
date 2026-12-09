export const supplierStatuses = [
  'Pending Client Review', 'Pending Contracts Review', 'Pending PM Review',
  'Pending Riggs Signature', 'Contract Executed', 'Pending Contract from GC',
  'Signed by Riggs/ Sent to GC', 'VOID',
];

export const amountPattern = /^(0|[1-9][0-9]{0,14})(\.[0-9]{1,4})?$/;
const uuidPattern = /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i;
const zeroUuid = '00000000-0000-0000-0000-000000000000';

export function canReview(row) {
  return row?.canReview === true && row.contractSide === 'SUPPLIER' &&
    Boolean(row.setupId && row.supplierCategory) && row.identityChanged === false &&
    Number.isSafeInteger(row.contractId) && row.contractId > 0 &&
    Number.isSafeInteger(row.revision) && row.revision > 0 && row.revision < 2147483647;
}

function validRequest(body) {
  return body && Object.keys(body).every(key =>
    ['requestId','expectedRevision','confirmReview','contractAmount','contractStatus'].includes(key)
  ) && typeof body.requestId === 'string' && uuidPattern.test(body.requestId) &&
    body.requestId !== zeroUuid && body.confirmReview === true &&
    Number.isSafeInteger(body.expectedRevision) && body.expectedRevision > 0 && body.expectedRevision < 2147483647 &&
    (!Object.hasOwn(body, 'contractStatus') || supplierStatuses.includes(body.contractStatus)) &&
    (!Object.hasOwn(body, 'contractAmount') || body.contractAmount === null ||
      (typeof body.contractAmount === 'string' && amountPattern.test(body.contractAmount) && !/\s/.test(body.contractAmount)));
}

export function decimalKey(value) {
  if (value == null) return null;
  const [whole, fraction = ''] = value.split('.');
  return whole + '.' + fraction.padEnd(4, '0');
}

export function reviewRequest(row, status, amount, requestId) {
  if (!canReview(row)) throw Error('Contract review is unavailable. Reload the contract.');
  const body = {requestId, expectedRevision: row.revision, confirmReview: true};
  if (!supplierStatuses.includes(status)) throw Error('Choose a supplier contract status.');
  if (status !== row.contractStatus) body.contractStatus = status;
  if (amount !== '' && (!amountPattern.test(amount) || /\s/.test(amount)))
    throw Error('Enter a positive amount or zero with up to 15 whole digits and 4 decimal places.');
  const value = amount === '' ? null : amount;
  if (decimalKey(value) !== decimalKey(row.contractAmount)) body.contractAmount = value;
  if (row.needsAccountingReview !== true && !Object.hasOwn(body, 'contractAmount') && !Object.hasOwn(body, 'contractStatus'))
    throw Error('The current values have already been reviewed.');
  if (!validRequest(body)) throw Error('Could not identify this review request.');
  return body;
}

export function savedReview(storage, key, validate = validRequest) {
  const raw = storage.getItem(key);
  if (raw === null) return null;
  const body = JSON.parse(raw);
  if (!validate(body)) throw Error('Invalid saved contract request.');
  return body;
}

export async function sendContractChange(contractId, action, body, fetcher = fetch) {
  const response = await fetcher(`/api/accounting/contracts/${contractId}/${action}`, {
    method: 'POST', credentials: 'same-origin', cache: 'no-store',
    headers: {'Content-Type':'application/json','X-Riggs-Accounting-Write':'1'},
    body: JSON.stringify(body),
  });
  if (!response.ok) {
    const err = new Error('The review result is unknown. Retry this same request to check it.');
    err.status = response.status;
    throw err;
  }
  const receipt = await response.json();
  if (receipt?.contractId !== contractId || receipt.requestId !== body.requestId ||
      receipt.revision !== body.expectedRevision + 1 || typeof receipt.replayed !== 'boolean' ||
      (action === 'review' && receipt.needsAccountingReview !== false)) throw Error('The contract receipt could not be verified. Retry this same request.');
  return receipt;
}

export function sendReview(contractId, body, fetcher = fetch) {
  return sendContractChange(contractId, 'review', body, fetcher);
}
