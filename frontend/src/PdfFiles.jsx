import {pdfFileActions} from './pdfFiles.mjs';
import './PendingSupplierDocuments.css';

// Shared document presentation; no storage lookup or independent viewer permissions.
// The filename opens the browser's PDF viewer. Download remains a separate action.
export function PdfFile({name, description, downloadHref=null}) {
  const actions = pdfFileActions(downloadHref);
  return <div className="n5-document-file">
    <span className="n5-document-icon" aria-hidden="true">PDF</span>
    <div className="n5-document-description">
      {actions?<a href={actions.viewHref} target="_blank" rel="noopener noreferrer" title="Open PDF in browser (new tab)">{name}</a>:<span>{name}</span>}
      {description&&<small>{description}</small>}
    </div>
    {actions&&<a className="secondary-button" href={actions.downloadHref} aria-label={`Download ${name}`}>Download</a>}
  </div>;
}

export function PdfFiles({files=[], emptyMessage='No verified documents linked.'}) {
  if (!files.length) return <p className="muted">{emptyMessage}</p>;
  return <div className="n5-supplier-documents">{files.map(file=><PdfFile key={file.id} name={file.name} description={file.description} downloadHref={file.downloadHref}/>)}</div>;
}
