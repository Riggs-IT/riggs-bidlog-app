import {useId, useRef, useState} from 'react';
import {modalBackdropProps} from './modalBackdrop.mjs';

const APPLICATIONS = Object.freeze([
  Object.freeze({key: 'operations', label: 'Operations', href: 'https://ops.riggscompanies.com/'}),
]);

export default function RiggsApplicationMenu({currentModule = "bid-log", canViewBidLog = true, canViewAdministration = false}) {
  const dialog = useRef(null);
  const opener = useRef(null);
  const id = useId();
  const [open, setOpen] = useState(false);
  function show() {
    if (!dialog.current || dialog.current.open) return;
    dialog.current.showModal();
    setOpen(true);
  }
  function close() {
    if (dialog.current?.open) dialog.current.close();
    setOpen(false);
    opener.current?.focus();
  }
  return <>
    <button ref={opener} className="brand-mark riggs-app-launcher" type="button"
      aria-label="Open Riggs applications" aria-haspopup="dialog" aria-expanded={open}
      aria-controls={id} title="Riggs applications" onClick={show}>R</button>
    <dialog ref={dialog} id={id} className="riggs-app-menu" aria-labelledby={`${id}-title`}
      onClose={() => setOpen(false)}
      {...modalBackdropProps(close, {native: true})}
      onCancel={event => {event.preventDefault(); event.stopPropagation(); close();}}
      onKeyDown={event => {if (event.key === 'Escape') {event.preventDefault(); event.stopPropagation(); close();}}}>
      <header className="riggs-app-menu-header">
        <div>
          <h2 id={`${id}-title`}>Riggs Applications</h2>
          <span>Currently in {currentModule === "accounting" ? "Accounting" : currentModule === "administration" ? "Administration" : "Bid Log"}</span>
        </div>
        <button className="riggs-app-menu-close" type="button" aria-label="Close applications" title="Close applications" onClick={close}>×</button>
      </header>
      <nav className="riggs-app-menu-links" aria-label="Riggs applications">
        {canViewBidLog && currentModule !== "bid-log" && <a href="/" onClick={close}><span>Bid Log</span><span aria-hidden="true">›</span></a>}
        {currentModule !== "accounting" && <a href="/accounting/contracts" onClick={close}><span>Accounting</span><span aria-hidden="true">›</span></a>}
        {canViewAdministration === true && currentModule !== "administration" && <a href="/administration" onClick={close}><span>Administration</span><span aria-hidden="true">›</span></a>}
        {APPLICATIONS.map(app => <a key={app.key} href={app.href}
          title={`Open ${app.label}`} onClick={close}>
          <span>{app.label}</span><span aria-hidden="true">›</span>
        </a>)}
      </nav>
    </dialog>
  </>;
}
