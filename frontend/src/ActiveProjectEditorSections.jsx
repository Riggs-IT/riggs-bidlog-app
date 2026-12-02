import ActiveProjectSection from './ActiveProjectSection.jsx';
import {SUPPLIERS} from './unnumberedProjectEditor.mjs';
import {projectEditorSectionFields} from './projectEditorLayout.mjs';
import {RefreshButton} from './ViewControls.jsx';
import ProjectSectionsToggle from './ProjectSectionsToggle.jsx';

// Shared ordering for the two project lifecycle states. Slots contain the
// identity-specific field adapters; layout must never decide write eligibility.
export function ActiveProjectEditorLayout({rootRef,basics,location,quantities,parties,design,riggs,gc,staffing,additional,scope,reference}){
  return <div ref={rootRef} className="active-project-section-flow">
    <div className="active-project-layout-pair">{basics}{location}</div>
    {quantities}{parties}{design}
    <div className="active-project-layout-pair active-project-teams-pair">{riggs}{gc}</div>
    {staffing}{additional}{scope}
    <div className="active-project-jis-reference">{reference}</div>
  </div>;
}
export function ActiveProjectSuppliers({renderField}){
  return <ActiveProjectSection sectionId="suppliers" kicker="MATERIALS" title="Authorized Suppliers & Contracts" className="bid-edit-section">
    <div className="m9b-supplier-grid"><div className="m9b-supplier-header"><strong>Category</strong><strong>Supplier</strong><strong>Amount</strong><strong>Contracts</strong></div>
      {SUPPLIERS.map(([key,label])=><div key={key} className="m9b-supplier-row"><strong>{label}</strong>{['Supplier','Amount','Files'].map(s=>renderField(key+s,true))}</div>)}
    </div>
  </ActiveProjectSection>;
}
export function ActiveProjectReferenceSections({fields,renderField}){
  return <>
    <ActiveProjectSuppliers renderField={renderField}/>
    <div className="active-project-layout-pair active-project-reference-pair">
      {['concrete','detailing'].map(id=><ActiveProjectSection key={id} sectionId={id} kicker="PROJECT" title={{concrete:'Concrete & Mix Designs',detailing:'Detailing & Submittals'}[id]} className="bid-edit-section"><div className="bid-edit-grid two-column">{projectEditorSectionFields(fields,id).map(f=>renderField(f.key))}</div></ActiveProjectSection>)}
    </div>
    <ActiveProjectSection sectionId="closeout" kicker="CLOSEOUT" title="Closeout" className="bid-edit-section">
      <div className="bid-edit-grid two-column">{projectEditorSectionFields(fields,'closeout').filter(f=>f.lane!=='workflow').map(f=>renderField(f.key))}</div>
      <div className="information-sheet-subheading">Recorded closeout status · read-only</div>
      <div className="project-information-grid">{projectEditorSectionFields(fields,'closeout').filter(f=>f.lane==='workflow').map(f=>renderField(f.key))}</div>
    </ActiveProjectSection>
  </>;
}
export function ActiveProjectHeaderControls({rootRef,onRefresh,busy=false,disabled=false}){
  return <div className="active-project-header-controls"><RefreshButton label="Refresh Project" onClick={onRefresh} busy={busy} disabled={disabled}/><ProjectSectionsToggle rootRef={rootRef} disabled={busy||disabled}/></div>;
}
export function ActiveProjectFooter({footerRef,saving,dirty,teamDirty,review,canSave,canDiscard,onSave,onDiscard,phase}){
  return <footer ref={footerRef} className="bid-log-edit-footer floating-editor-footer">
    <div className="floating-editor-footer-status"><small>{saving?(phase||'Saving changes…'):review?'Review the latest values before saving.':dirty?'Unsaved changes.':teamDirty?'Team has unsaved changes.':'No unsaved changes.'}</small>
      {dirty&&<span className="floating-editor-dirty-indicator">Unsaved changes</span>}
    </div>
    <div className="bid-log-edit-footer-actions">
      <button type="button" className="secondary-button" disabled={!canDiscard} onClick={onDiscard}>Discard Changes</button>
      <button type="button" className="bid-log-save-button" disabled={!canSave} onClick={onSave}>{saving?'Saving…':'Save Changes'}</button>
    </div>
  </footer>;
}
