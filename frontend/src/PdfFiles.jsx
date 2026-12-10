import {useId,useRef} from 'react';
import {pdfFileActions} from './pdfFiles.mjs';
import {modalBackdropProps} from './modalBackdrop.mjs';
import './PendingSupplierDocuments.css';

// Shared file actions; preserve the existing authorized, receipt-bound URLs.
export function PdfFile({name, description, downloadHref=null}) {
  const actions = pdfFileActions(downloadHref);
  const dialog = useRef(null), trigger = useRef(null), title = useId();
  function close(){if(dialog.current?.open)dialog.current.close();}
  return <div className="n5-document-file">
    <span className="n5-document-icon" aria-hidden="true">PDF</span>
    <div className="n5-document-description">
      <span>{name}</span>
      {description&&<small>{description}</small>}
    </div>
    {actions&&<>
      <button ref={trigger} type="button" className="n5-pdf-open" aria-haspopup="dialog" aria-label={`Open ${name}`} onClick={()=>dialog.current?.showModal()}>Open</button>
      <dialog ref={dialog} className="n5-pdf-dialog" aria-labelledby={title} {...modalBackdropProps(close,{native:true})}
        onClose={()=>trigger.current?.focus()} onCancel={e=>{e.preventDefault();e.stopPropagation();close();}}
        onKeyDown={e=>{if(e.key==='Escape'){e.stopPropagation();e.preventDefault();close();}}}>
        <div className="n5-pdf-dialog-heading"><h3 id={title}>Open document</h3><button type="button" className="n5-pdf-close" onClick={close} aria-label="Close document actions">×</button></div>
        <p className="n5-pdf-dialog-name">{name}</p>
        <div className="n5-pdf-options">
          <a className="n5-pdf-option" href={actions.viewHref} target="_blank" rel="noopener noreferrer" onClick={close}>View</a>
          <a className="n5-pdf-option" href={actions.downloadHref} download onClick={close}>Download</a>
        </div>
      </dialog>
    </>}
  </div>;
}

export function PdfFiles({files=[], emptyMessage='No verified documents linked.'}) {
  if (!files.length) return <p className="muted">{emptyMessage}</p>;
  return <div className="n5-supplier-documents">{files.map(file=><PdfFile key={file.id} name={file.name} description={file.description} downloadHref={file.downloadHref}/>)}</div>;
}
