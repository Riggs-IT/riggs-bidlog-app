import {MAX_SUPPLIER_PDF, SUPPLIER_CATEGORIES, supplierName} from '../supplierDocuments.mjs';

const positive = n => Number.isSafeInteger(n) && n > 0;
const validRevision = n => positive(n) && n <= 2147483647;
const pilot = 'cfe95e14-91aa-50f6-88fc-e11fd96650d5';

export function nativeSupplier(row) {
  return row?.contractSide === 'SUPPLIER' && row.setupId?.toLowerCase() === pilot &&
    SUPPLIER_CATEGORIES.has(row.supplierCategory) && row.identityChanged === false &&
    positive(row.contractId) && validRevision(row.revision);
}

export function attentionContracts(body) {
  if (!Array.isArray(body?.items) || body.items.length > SUPPLIER_CATEGORIES.size)
    throw Error('Unexpected supplier review list.');
  const categories = new Set();
  let previous = 0;
  for (const item of body.items) {
    if (!positive(item?.contractId) || item.contractId <= previous || !validRevision(item.revision) ||
        !SUPPLIER_CATEGORIES.has(item.supplierCategory) || categories.has(item.supplierCategory) ||
        typeof item.supplier !== 'string' || !item.supplier.trim() ||
        (item.jobName !== null && typeof item.jobName !== 'string') ||
        (item.jobNumber !== null && item.jobNumber !== '1202'))
      throw Error('Unexpected supplier review item.');
    previous = item.contractId;
    categories.add(item.supplierCategory);
  }
  return body.items;
}

async function read(path, signal, request) {
  const response = await request(path, {signal, credentials:'same-origin', cache:'no-store', headers:{Accept:'application/json'}});
  if (!response.ok) {
    const err = new Error('Accounting information is unavailable.');
    err.status = response.status;
    throw err;
  }
  return response.json();
}

export async function readAttention(signal, request=fetch) {
  return attentionContracts(await read('/api/accounting/contracts/review-attention', signal, request));
}

export async function readDocuments(row, signal, request=fetch) {
  if (!nativeSupplier(row)) throw Error('Select a JIS supplier contract.');
  const data = await read(`/api/accounting/contracts/${row.contractId}/documents?expectedRevision=${row.revision}`, signal, request);
  if (data?.contractId !== row.contractId || data.revision !== row.revision ||
      data.needsAccountingReview !== row.needsAccountingReview ||
      (data.lastReviewedRevision !== null && (!validRevision(data.lastReviewedRevision) ||
        data.lastReviewedRevision < 2 || data.lastReviewedRevision > data.revision)) ||
      !Array.isArray(data.documents) || !data.documents.length || data.documents.length > 100)
    throw Error('Unexpected contract document receipt.');
  const operationIds=new Set();
  for (const doc of data.documents) {
    if (doc?.operationId!==undefined) {
      if (typeof doc.operationId!=="string" || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(doc.operationId) || doc.operationId==="00000000-0000-0000-0000-000000000000" || operationIds.has(doc.operationId)) throw Error("Invalid document operation.");
      operationIds.add(doc.operationId);
    }
    supplierName(doc?.name);
    if (!positive(doc.sizeBytes) || doc.sizeBytes > MAX_SUPPLIER_PDF || typeof doc.sha256 !== 'string' ||
        doc.sha256.length !== 64 || !/^[0-9a-f]{64}$/.test(doc.sha256) || typeof doc.addedSinceReview !== 'boolean' ||
        (data.lastReviewedRevision === null && !doc.addedSinceReview) ||
        (!data.needsAccountingReview && doc.addedSinceReview))
      throw Error('Unexpected contract document.');
  }
  if(operationIds.size && operationIds.size!==data.documents.length)throw Error("Incomplete document identities.");
  return data;
}

export function contractDownloadHref(row,doc) {
  if (!nativeSupplier(row) || typeof doc?.operationId!=="string" || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(doc.operationId) || doc.operationId==="00000000-0000-0000-0000-000000000000") return null;
  return `/api/accounting/contracts/${row.contractId}/documents/${row.revision}/${doc.operationId}/download`;
}
