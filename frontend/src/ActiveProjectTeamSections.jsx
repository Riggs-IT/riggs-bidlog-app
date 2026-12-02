import {useEffect,useId,useMemo,useRef,useState} from 'react';
import {canonicalDirectory,nameKey} from './gcReference.js';
import ProjectSetupIdentityPicker from './ProjectSetupIdentityPicker.jsx';
import {TeamChip, TeamDialog} from './ProjectSetupTeamSections.jsx';
import {present,officeName,officeSelection,contactChanges} from './activeProjectTeamModel.mjs';

// Both controllers supply typed, authorized descriptors. A modal never writes
// to a provider, and never substitutes a string for a verified integer ID.
export function ActiveProjectOfficeTeam({roles,onChange,disabled=false}) {
  const [editor,setEditor]=useState(null),[confirm,setConfirm]=useState(null);
  const choices=roles.filter(r=>r.canEdit&&r.options.length);
  const rows=roles.filter(r=>present(r.value)||present(r.currentLabel));
  const selected=roles.find(r=>r.key===editor?.key);
  const selection=selected&&officeSelection(selected,editor?.id);
  function commit(r,id){
    const result=officeSelection(r,id);
    if(disabled||!result.ok)return;
    onChange(r.key,result.value);setEditor(null);setConfirm(null);
  }
  function stage(){
    if(!selected||!selection?.ok||disabled)return;
    if(present(selected.value)&&String(selected.value)!==String(editor.id)){
      setConfirm({key:selected.key,id:editor.id,prior:selected.value});setEditor(null);
    }else commit(selected,editor.id);
  }
  const confirmRole=roles.find(r=>r.key===confirm?.key);
  return <div className="setup-team-section" aria-label="Riggs Team">
    {roles.some(r=>r.canEdit)&&<div className="setup-team-toolbar"><button type="button" className="secondary-button" disabled={disabled||!choices.length} onClick={()=>setEditor({key:choices[0].key,id:null,adding:true})}>+ Add Riggs person</button></div>}
    <div className="setup-team-chips">
      {!rows.length&&<p className="setup-team-empty">No office team assigned.</p>}
      {rows.map(r=><TeamChip key={r.key} label={officeName(r)} role={r.label} disabled={disabled||!r.canEdit||!r.options.length}
        onEdit={()=>setEditor({key:r.key,id:r.value,adding:false})}
        onRemove={r.canEdit&&r.canClear&&present(r.value)?()=>setConfirm({key:r.key,id:null,prior:r.value}):undefined}/>)}
    </div>
    {editor&&selected&&<TeamDialog eyebrow="ACTIVE PROJECT" picker title={editor.adding?'Add Riggs person':'Edit Riggs person'} onClose={()=>setEditor(null)}
      actions={<><button type="button" className="secondary-button" onClick={()=>setEditor(null)}>Cancel</button><button type="button" className="primary-button" disabled={disabled||!selection?.ok||editor.id==null} onClick={stage}>Add to changes</button></>}>
      <div className="setup-team-grid setup-team-riggs-grid">
        <label>Role<select disabled={disabled||!editor.adding} value={selected.key} onChange={e=>setEditor({key:e.target.value,id:null,adding:true})}>
          {(editor.adding?choices:[selected]).map(r=><option key={r.key} value={r.key}>{r.label}</option>)}
        </select></label>
        <ProjectSetupIdentityPicker label="Riggs person" value={editor.id} options={selected.options} allowClear={false} disabled={disabled||!selected.canEdit} currentLabel={editor.id===selected.value?officeName(selected):''} onChange={id=>setEditor(old=>({...old,id}))}/>
      </div>
    </TeamDialog>}
    {confirm&&confirmRole&&<TeamDialog eyebrow="ACTIVE PROJECT" title={confirm.id===null?'Remove Riggs team assignment?':'Replace Riggs team assignment?'} description={`${officeName(confirmRole)} · ${confirmRole.label}`} onClose={()=>setConfirm(null)} actions={<>
      <button type="button" className="secondary-button" onClick={()=>setConfirm(null)}>Cancel</button><button type="button" className={confirm.id===null?'setup-team-danger-button':'primary-button'} disabled={disabled||confirmRole.value!==confirm.prior||!officeSelection(confirmRole,confirm.id).ok} onClick={()=>commit(confirmRole,confirm.id)}>Confirm {confirm.id===null?'removal':'replacement'}</button></>}><p className="setup-team-removal-note">This changes the project draft only. Use Save Changes to persist it.</p></TeamDialog>}
  </div>;
}

// One search control, not the old selected-chip + separate search bar. Active
// Project's typed writer still saves the company NAME. Never infer or replace
// an existing name without an explicit directory selection.
export function ActiveProjectGcPicker({value='',options=[],lookupOptions=null,currentLabel='',loading=false,error=null,disabled=false,onChange,onRetry,previewing=false,allowClear=false}) {
  const root=useRef(null);
  const listId=useId();
  const [activeIndex,setActiveIndex]=useState(0);
  const [open,setOpen]=useState(false);
  const [query,setQuery]=useState('');
  const lookup=Array.isArray(lookupOptions);
  const directory=useMemo(()=>{
    if(!lookup)return canonicalDirectory(options);
    // Exact server-authorized Form140 IDs; never collapse distinct entries by name.
    return {items:lookupOptions.map(option=>{
      const row=options.find(r=>r.cognitoLookupId===option.id);
      return {id:option.id,name:option.label,cityStateZip:row?.cityStateZip,streetAddress:row?.streetAddress};
    })};
  },[options,lookup,lookupOptions]);
  const shown=lookup?(directory.items.find(item=>item.id===value)?.name||currentLabel||(present(value)?`Unverified ID ${value}`:'')):(value||'');
  const choose=item=>{onChange(lookup?item.id:item.name);setOpen(false);};
  const matches=useMemo(()=>directory.items.filter(item=>nameKey([item.name,item.cityStateZip].join(' ')).includes(nameKey(query))).slice(0,65),[directory,query]);
  useEffect(()=>{
    const close=event=>{if(!root.current?.contains(event.target)) setOpen(false);};
    document.addEventListener('pointerdown',close);return ()=>document.removeEventListener('pointerdown',close);
  },[]);
  return <div className="active-project-gc-combobox" ref={root}>
    <label className="bid-edit-field"><span>General Contractor</span>
      <input type="search" role="combobox" aria-label="Search General Contractor" aria-expanded={open}
        value={open?query:shown} disabled={disabled} aria-controls={listId}
        aria-activedescendant={open&&matches[activeIndex]?`${listId}-option-${activeIndex}`:undefined}
        placeholder="Search general contractors…"
        onFocus={()=>{setOpen(true);setQuery('');}}
        onChange={event=>{setOpen(true);setQuery(event.target.value);setActiveIndex(0);}}
        onKeyDown={event=>{
          if(event.key==='Escape'){event.stopPropagation();setOpen(false);}
          if(event.key==='ArrowDown'){event.preventDefault();setActiveIndex(i=>Math.min(matches.length-1,i+1));}
          if(event.key==='ArrowUp'){event.preventDefault();setActiveIndex(i=>Math.max(0,i-1));}
          if(event.key==='Enter' && open && matches[activeIndex] && !loading && !error){event.preventDefault();choose(matches[activeIndex]);}
        }}/>
    </label>
    {open && !disabled && <div role="listbox" id={listId} className="active-project-gc-options" aria-label="Verified contractor choices">
      {loading && <p>Loading contractors…</p>}
      {error && <p role="alert">Directory unavailable. Saved GC unchanged. <button type="button" onClick={onRetry}>Retry</button></p>}
      {!loading && !error && matches.map((row,index)=><button key={row.id} id={`${listId}-option-${index}`} type="button" role="option" aria-selected={index===activeIndex}
        onMouseEnter={()=>setActiveIndex(index)} onClick={()=>{choose(row);}}><strong>{row.name}</strong><small>{row.cityStateZip||row.streetAddress||'Verified directory company'}</small></button>)}
      {!loading && !error && !matches.length && <p>No matching verified GC.</p>}
    </div>}
    {lookup&&allowClear&&present(value)&&!disabled&&<button type="button" className="secondary-button" onClick={()=>onChange(null)}>Clear GC</button>}
    {shown && !previewing && <small>Saved company: {shown}</small>}
  </div>;
}

// Two scalar compatibility contacts, not a new roster or provider write path.
const CONTACT_LABELS={gcPmName:'Full name',gcSuperName:'Full name',gcPmOffice:'Office phone',gcPmMobile:'Mobile phone',gcSuperMobile:'Mobile phone',gcPmEmail:'Email',gcSuperEmail:'Email'};
export function ActiveProjectGcTeam({contacts,onChange,disabled=false,complete=true}){
  const [editor,setEditor]=useState(null),[remove,setRemove]=useState(null);
  const hasContact=c=>c.fields.some(f=>present(f.value));
  const editable=c=>c.fields.some(f=>f.canEdit);
  const choices=contacts.filter(c=>editable(c));
  const selected=contacts.find(c=>c.role===editor?.role);
  const removal=contacts.find(c=>c.role===remove);
  const draftFor=c=>Object.fromEntries(c.fields.map(f=>[f.key,f.value]));
  function open(c,adding=false){setEditor({role:c.role,draft:draftFor(c),adding});}
  function stage(){
    if(disabled||!selected||!editable(selected))return;
    const result=contactChanges(selected,editor.draft);
    if(!result.ok)return;
    onChange(result.changes);setEditor(null);
  }
  return <div className="setup-team-section" aria-label="GC Team">
    {!!choices.length&&<div className="setup-team-toolbar"><button type="button" className="secondary-button" disabled={disabled} onClick={()=>open(choices.find(c=>!hasContact(c))??choices[0],true)}>+ Add GC Team member</button></div>}
    <div className="setup-team-chips">
      {!contacts.some(hasContact)&&<p className="setup-team-empty">{complete?'No GC contacts.':'Contact details unavailable.'}</p>}
      {contacts.filter(hasContact).map(c=><TeamChip key={c.role} label={String(c.fields[0].value||'').trim()||'Unnamed GC contact'} role={c.label} disabled={disabled} onEdit={()=>open(c)} onRemove={complete&&editable(c)&&contactChanges(c,{}, {remove:true}).ok?()=>setRemove(c.role):undefined}/>)}
    </div>
    {editor&&selected&&<TeamDialog eyebrow="ACTIVE PROJECT" title={editor.adding?'Add GC Team member':selected.label} onClose={()=>setEditor(null)} actions={<>
      <button type="button" className="secondary-button" onClick={()=>setEditor(null)}>{editable(selected)?'Cancel':'Done'}</button>
      {editable(selected)&&<button type="button" className="primary-button" disabled={disabled||!contactChanges(selected,editor.draft).ok} onClick={stage}>Add to changes</button>}</>}>
      <div className="setup-team-grid active-gc-contact-modal-grid">
        <label>Role<select value={selected.role} disabled={disabled||!editor.adding} onChange={e=>open(choices.find(c=>c.role===e.target.value),true)}>{(editor.adding?choices:[selected]).map(c=><option key={c.role} value={c.role}>{c.label}</option>)}</select></label>
        {selected.fields.map(f=><label key={f.key}>{CONTACT_LABELS[f.key]}<input type={f.key.endsWith('Email')?'email':f.key.endsWith('Name')?'text':'tel'} value={editor.draft[f.key]??''} disabled={disabled||!f.canEdit} onChange={e=>setEditor(old=>({...old,draft:{...old.draft,[f.key]:e.target.value}}))}/></label>)}
      </div><p className="setup-team-removal-note">Contact details are staged until Save Changes.</p>
    </TeamDialog>}
    {removal&&<TeamDialog eyebrow="ACTIVE PROJECT" title={`Remove ${removal.label}?`} onClose={()=>setRemove(null)} actions={<><button type="button" className="secondary-button" onClick={()=>setRemove(null)}>Cancel</button><button type="button" className="setup-team-danger-button" disabled={disabled||!complete||!contactChanges(removal,{}, {remove:true}).ok} onClick={()=>{const result=contactChanges(removal,{}, {remove:true});if(complete&&!disabled&&result.ok){onChange(result.changes);setRemove(null);}}}>Confirm removal</button></>}><p className="setup-team-removal-note">This clears the supported contact fields in the draft only.</p></TeamDialog>}
  </div>;
}
