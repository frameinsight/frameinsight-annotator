import {extendRecovery,writeRecovery,readRecovery,deleteRecovery,journalKey} from './recovery-journal';
import {editTrack,canEditTrack} from './track-edit';
import {repairMarker,repairBetweenNewBoxes} from './gap-repair';
import {unusedBoxColor,trackColor} from './colors';
import {create} from 'zustand';
import {interpolatePerson,markCorrected,isGeometryGenerated} from './interpolation';
import {assignPerson as assignPersonInDomain} from './identity';
import {VISIBLE_ONLY,videoIdentityIds,trackIdConflict,legacyExtended,boxStyle,classColor,classKey,geometryForClass,orderedGeometryKeys,geometryLabel,getBox,setBox as putBox,boxKeys,type Box} from './types';
import {deleteGeometryRange,prepareGeometryFrame,protectReturnGap} from './hidden-range';
import {copyVisibleToExtended,copyClassTrack as copyClassInDomain} from './copy-visible';
import {previewRestoreRange as previewRecovery,restoreRange as restoreRecovery,type RestoreMode,type RestorePreview} from './restore-range';
import {set as dbSet,del as dbDelete} from 'idb-keyval';
import {api,post} from './api';
import {type Domain,type Project,type Operation,type Change,type Geometry,type Observation,type Proposal,uuid,currentObservation,inheritFrameIndex,emptyObservation,observationIssues,validateDomain} from './types';
export type ProjectSettingsUpdate={object_types?:import('./attribute-types').ObjectType[];base_revision:number;name:string;class_renames:Record<string,string>;new_classes?:string[];deleted_classes?:string[];deletion_confirmed?:boolean;request_id:string};
export type ProjectDeletionResult={deleted:boolean;project_id:string;cleanup_warning?:string|null};
type Store={importAnnotations:(label:string,changes:Change[],baseRevision:number)=>boolean;deletingProjectId:string|null;deleteProject:(id:string,revision:number)=>Promise<ProjectDeletionResult>;unregisteredTracks:Record<string,boolean>;settingsSaving:boolean;saveProjectSettings:(id:string,update:ProjectSettingsUpdate)=>Promise<Project>;selectClass:(name:string)=>void;copyClassTrack:(source:Geometry,targetClass:string)=>boolean;previewRestoreRange:(start:number,end:number,mode:RestoreMode,operations?:Operation[])=>RestorePreview;restoreRange:(start:number,end:number,mode:RestoreMode,operations?:Operation[])=>boolean;copyVisibleToExtended:()=>void;forgetProject:(id:string)=>Promise<void>;markHiddenRange:(start:number,end:number)=>boolean;saveNow:()=>Promise<void>;hiddenIds:Record<string,boolean>;togglePersonVisibility:(id:string)=>void;focusPerson:(id:string)=>void;showAllPeople:()=>void;selectPerson:(id:string)=>void;deletePerson:(id:string)=>boolean;assignPerson:(target:string,personId:number|null,className:string,color:string,geometry?:Geometry)=>boolean;frameTimes:Record<string,(number|null)[]>;fillInterpolation:()=>void;project:Project|null;videoId:string;frame:number;activeId:string;geometry:Geometry;saveStatus:string;saveError:string;notice:string;pending:Operation[];history:Operation[];redoStack:Operation[];ready:boolean;load:(id:string)=>Promise<void>;commit:(label:string,fn:(d:Domain)=>void,trackOnly?:boolean)=>boolean;navigate:(n:number)=>void;undo:()=>void;redo:()=>void;retry:()=>void;newPerson:()=>void;editObservation:(label:string,fn:(o:Observation)=>void,propagate?:boolean,gapStart?:number)=>boolean;setBox:(geometry:Geometry,box:Box|null,proposal?:Proposal,context?:{videoId:string;frame:number;activeId:string;skipInterpolation?:boolean})=>boolean;equal:()=>void;copyPrevious:()=>void;approve:()=>boolean;rename:(id:string,n:number|null)=>void;toast:(message:string)=>void;};
let pumpTask:Promise<void>|null=null;let persistChain=Promise.resolve();
let lastPersisted:{record:any;task:Promise<void>}|null=null;
const deletedProjects=new Set<string>();
export function markProjectDeleted(id:string){
 deletedProjects.add(id);
 if(useStore.getState().project?.id===id)useStore.setState({saveStatus:'Project deleted',saveError:'This project was deleted in another tab. Unsaved edits remain in this browser until you discard them.'});
}
function assertProjectExists(id:string){if(deletedProjects.has(id))throw new Error('This project was deleted. It cannot be saved or reopened.');}
const clone=<T,>(x:T):T=>structuredClone(x);
const same=(a:any,b:any)=>JSON.stringify(a)===JSON.stringify(b);
const positionKey=(id:string)=>'frameinsight:position:'+id;
function persist(){
 const s=useStore.getState();if(!s.project)return Promise.resolve();
 // Capture immutable references, then serialize checkpoint/operation writes.
 // Repeated Save calls with identical content share the same durable write.
 const record={project:s.project,pending:s.pending,history:s.history,redoStack:s.redoStack,videoId:s.videoId,frame:s.frame,activeId:s.activeId,geometry:s.geometry};
 const previous=lastPersisted?.record;
 if(previous?.project===record.project&&previous.pending===record.pending&&previous.history===record.history&&previous.redoStack===record.redoStack)return lastPersisted!.task;
 const task=persistChain.then(()=>writeRecovery(record));
 lastPersisted={record,task};persistChain=task.catch(()=>{if(lastPersisted?.task===task)lastPersisted=null;});return task;
}
async function durableAndPump(){try{await persist();void pump();}catch(e){useStore.setState({saveStatus:'Save failed',saveError:'Browser storage failed. Keep this tab open and export a recovery copy. '+String(e)});}}
function pump():Promise<void>{
 if(pumpTask)return pumpTask;
 pumpTask=Promise.resolve().then(async()=>{try{while(useStore.getState().pending.length){
  const s=useStore.getState(), op=s.pending[0], pid=s.project!.id;
  assertProjectExists(pid);await persist();useStore.setState({saveStatus:'Saving'});
  const result=await post('/projects/'+pid+'/operations'+(op.changes.length>50000?'/annotation-import':''),op);
  assertProjectExists(pid);if(useStore.getState().project?.id!==pid)break;
  if(result.classes)useStore.setState({project:{...useStore.getState().project!,classes:result.classes,class_colors:result.class_colors}});
  useStore.setState({pending:useStore.getState().pending.filter(p=>p.id!==op.id),saveError:''});await persist();
 }
 useStore.setState({saveStatus:'Saved'});
 }catch(e){useStore.setState({saveStatus:'Save failed',saveError:String(e)});}finally{pumpTask=null;}});
 return pumpTask;
}
function queue(op:Operation,state:Domain,history:Operation[],redoStack:Operation[]){
 const s=useStore.getState();const project={...s.project!,state,revision:s.project!.revision+1};extendRecovery(s.project!,project,op);inheritFrameIndex(s.project!.state.observations,state.observations,op.changes);useStore.setState({project,pending:[...s.pending,op],history,redoStack,saveStatus:'Saving',saveError:''});void durableAndPump();
}
function commitDomain(label:string,fn:(d:Domain)=>void,trackOnly=false,annotationImport=false){
  const s=useStore.getState();if(!s.project)return false;if(deletedProjects.has(s.project.id)){s.toast('This project was deleted. Return to your projects.');return false;}if(s.settingsSaving){s.toast('Wait for project settings to finish saving.');return false;}
  const before=s.project.state;let after:Domain,changes:Change[]=[];
  try{
   if(trackOnly&&canEditTrack(s.project,s.videoId,s.activeId)){const result=editTrack(s.project,s.videoId,s.activeId,fn,{frame:s.frame,geometry:s.geometry});after=result.state;changes=result.changes;}
   else{
    after=clone(before);fn(after);invalidate(before,after);validateDomain(after,s.project.videos);
    for(const col of Object.keys(before) as (keyof Domain)[])for(const id of new Set([...Object.keys(before[col]),...Object.keys(after[col])]))if(!same(before[col][id],after[col][id]))changes.push({collection:col,id,before:before[col][id]??null,after:after[col][id]??null});
   }
  }catch(e){s.toast(String(e));return false;}
  if(!changes.length)return true;
  if(changes.length>50000&&!annotationImport){s.toast('This action changes more than 50,000 items. Choose a smaller frame range. Nothing was changed.');return false;}
  const op:Operation={id:uuid(),label,base_revision:s.project.revision,video_id:s.videoId||null,frame_index:s.frame,changes,compensates:null};
  // Leave room for the compensation UUID, label and revision in Undo/Redo.
  if(annotationImport&&new Blob([JSON.stringify(op)]).size>256*1024*1024-4096){s.toast('Annotation import save exceeds 256 MiB. Nothing was changed. Use a smaller video export.');return false;}
  queue(op,after,[...s.history,op].slice(-200),[]);return true;
}
function invalidate(before:Domain,after:Domain){
 const frames=new Set<string>(),identities=new Set<string>();
 for(const id of new Set([...Object.keys(before.identities),...Object.keys(after.identities)]))if(!same(before.identities[id],after.identities[id]))identities.add(id);
 for(const o of Object.values(after.observations))if(identities.has(o.identity_uuid)){o.review_state='draft';frames.add(o.video_id+':'+o.frame_index);}
 for(const id of new Set([...Object.keys(before.observations),...Object.keys(after.observations)])){
  const old=before.observations[id],o=after.observations[id];
  if(!same(old,o)){if(old)frames.add(old.video_id+':'+old.frame_index);if(o)frames.add(o.video_id+':'+o.frame_index);}
 }
 for(const r of Object.values(after.reviews))if(frames.has(r.video_id+':'+r.frame_index)){r.complete=false;r.checked_all_people=false;}
}
export const useStore=create<Store>((set,get)=>({
 unregisteredTracks:{},
 deletingProjectId:null,
 settingsSaving:false,
 saveProjectSettings:async(id,update)=>{
  assertProjectExists(id);
  if(get().settingsSaving)throw new Error('Project settings are already saving.');
  set({settingsSaving:true});
  try{
   // The revision covers both annotation edits and settings. Drain this tab's
   // queue before requesting an atomic rename; an inactive recovery journal
   // must never be silently replaced by a server snapshot.
   await persistChain;
   const active=get().project?.id===id;
   if(active)await get().saveNow();
   const local=await getJournal(id);
   if(!active&&local?.pending?.length)throw new Error('Open a video in this project and save your pending edits before changing its settings.');
   const saved=await api<Project>('/projects/'+id+'/settings',{method:'PATCH',body:JSON.stringify(update)});
   assertProjectExists(id);
   const mappedGeometry=(geometry:Geometry,identityId:string)=>{
    const original=(liveProject:Project|undefined)=>boxStyle(liveProject?.state.identities[identityId],geometry).class_name;
    const oldName=original(active?get().project||undefined:local?.project);
    const name=update.class_renames[oldName]||oldName;
    const selected=saved.classes?.includes(name)?name:saved.classes?.[0];
    return selected?geometryForClass(saved.state.identities[identityId],selected):classKey('Person');
   };
   const live=get();
   if(live.project?.id===id){
    const changed=saved.revision!==live.project.revision||!same(saved.classes,live.project.classes)||saved.name!==live.project.name;
    set({project:saved,geometry:mappedGeometry(live.geometry,live.activeId),activeId:saved.state.identities[live.activeId]?live.activeId:'',hiddenIds:Object.fromEntries(Object.entries(live.hiddenIds).filter(([id])=>!!saved.state.identities[id])),unregisteredTracks:Object.fromEntries(Object.entries(live.unregisteredTracks).filter(([id])=>!!saved.state.identities[id])),history:changed?[]:live.history,redoStack:changed?[]:live.redoStack,pending:[],saveStatus:'Saved',saveError:''});
    try{await persist();}catch(e){set({saveError:'Project settings were saved to the server, but the local recovery copy could not be refreshed. '+String(e)});}
   }else if(local){
    // Server edit history is retained and renamed for deleted-range recovery.
    // Local undo stacks are cleared because older implicit class slots may
    // acquire explicit styles and no longer match compensation snapshots.
    const changed=saved.revision!==local.project?.revision||!same(saved.classes,local.project?.classes)||saved.name!==local.project?.name;
    const {journalVersion:_version,checkpointKey:_checkpoint,operations:_operations,...snapshot}=local;
    const record={...snapshot,project:saved,geometry:mappedGeometry(local.geometry||classKey(saved.classes?.[0]||'Person'),local.activeId),activeId:saved.state.identities[local.activeId]?local.activeId:'',pending:[],history:changed?[]:local.history||[],redoStack:changed?[]:local.redoStack||[]};
    const task=persistChain.then(()=>dbSet(journalKey(id),record));persistChain=task.catch(()=>{});
    try{await task;}catch{await dbDelete(journalKey(id));}
   }
   try{const raw=localStorage.getItem(positionKey(id));if(raw){const position=JSON.parse(raw);if(typeof position.geometry==='string')localStorage.setItem(positionKey(id),JSON.stringify({...position,geometry:mappedGeometry(position.geometry,position.activeId),activeId:saved.state.identities[position.activeId]?position.activeId:''}));}}catch{/* Cursor recovery is optional; annotation data is already saved. */}
   try{const key='frameinsight:classVisibility:'+id;const hidden=JSON.parse(localStorage.getItem(key)||'{}');const next=Object.fromEntries(Object.entries(hidden).filter(([name])=>!update.deleted_classes?.includes(name)).map(([name,value])=>[update.class_renames[name]||name,value]).filter(([name])=>saved.classes?.includes(String(name))));localStorage.setItem(key,JSON.stringify(next));}catch{/* Display preferences are optional. */}
   return saved;
  }finally{set({settingsSaving:false});}
 },
 selectClass:(name)=>{const s=get();set({geometry:geometryForClass(s.project?.state.identities[s.activeId],name)});},
 copyClassTrack:(source,targetClass)=>{const s=get();if(!s.activeId||s.hiddenIds[s.activeId]){s.toast('Select a visible track first');return false;}let result={count:0,geometry:geometryForClass(s.project!.state.identities[s.activeId],targetClass)};const ok=s.commit('Copy class across video',d=>{result=copyClassInDomain(d,s.videoId,s.activeId,source,targetClass,classColor(s.project,targetClass));});if(ok){set({geometry:result.geometry});void durableAndPump();s.toast(result.count?`${result.count} ${targetClass} boxes copied. Resize at keyframes; Ctrl+Z undoes the whole copy.`:'All source frames already have target-class boxes.');}return ok;},
 previewRestoreRange:(start,end,mode,operations)=>{const s=get();if(!s.project)return {start,end,mode,geometry:s.geometry,canRestore:false,restoredBoxes:0,keptBoxes:0,remainingBlockedFrames:0,anchorFrames:[],warnings:[],error:'Open a video and select a person first.'};return previewRecovery(s.project.state,s.videoId,s.activeId,start,end,s.project.videos[s.videoId]?.frame_count||0,s.geometry,mode,operations??s.history,s.frameTimes[s.videoId]);},
 restoreRange:(start,end,mode,operations)=>{const s=get();if(!s.project)return false;let result:RestorePreview|undefined;const ok=s.commit(mode==='original'?'Recover original deleted boxes':'Restore deleted range with interpolation',d=>{result=restoreRecovery(d,s.videoId,s.activeId,start,end,s.project!.videos[s.videoId].frame_count,s.geometry,mode,operations??s.history,s.frameTimes[s.videoId]);});if(ok&&result)s.toast(`${result.restoredBoxes} boxes restored; ${result.keptBoxes} existing boxes kept.${result.remainingBlockedFrames?' '+result.remainingBlockedFrames+' deleted frames still need boundary boxes.':''} Ctrl+Z undoes this recovery.`);return ok;},
 copyVisibleToExtended:()=>{
  const s=get();if(!s.activeId||s.hiddenIds[s.activeId])return s.toast('Select a visible person first');
  let count=0;
  if(s.commit('Copy Visible to Extended across video',d=>{count=copyVisibleToExtended(d,s.videoId,s.activeId)})){
   set({geometry:'person_ext'});void durableAndPump();
   s.toast(count?`${count} Extended boxes copied across this video. Resize at keyframes; Ctrl+Z undoes the whole copy.`:'All available Visible boxes already have Extended boxes.');
  }
 },
 deleteProject:async(id,revision)=>{
  if(get().settingsSaving)throw new Error('Wait for project changes to finish saving.');
  set({settingsSaving:true,deletingProjectId:id});
  try{
   await persistChain;
   if(get().project?.id===id)await get().saveNow();
   else if((await getJournal(id))?.pending?.length)throw new Error('Open a video in this project and save your pending edits before deleting it.');
   const result=await api<ProjectDeletionResult>('/projects/'+id+'?confirmed=true&base_revision='+revision,{method:'DELETE'});
   markProjectDeleted(id);
   try{await get().forgetProject(id);}catch{result.cleanup_warning=[result.cleanup_warning,'The project was deleted, but this browser could not clear its local recovery copy. Reload the app before continuing.'].filter(Boolean).join(' ');}
   return result;
  }finally{set({settingsSaving:false,deletingProjectId:null});}
 },
 forgetProject:async(id)=>{
  await persistChain;
  if(get().project?.id===id)set({project:null,videoId:'',frame:0,activeId:'',geometry:classKey('Person'),pending:[],history:[],redoStack:[],hiddenIds:{},unregisteredTracks:{},frameTimes:{},saveStatus:'Saved',saveError:''});
  try{await deleteRecovery(id);}finally{
   for(const key of [positionKey(id),'frameinsight:visibility:'+id,'frameinsight:classVisibility:'+id])localStorage.removeItem(key);
   if(localStorage.getItem('frameinsight:lastProject')===id)localStorage.removeItem('frameinsight:lastProject');
  }
 },
 saveNow:async()=>{if(get().project)assertProjectExists(get().project!.id);await persist();do{await pump();if(get().saveStatus==='Save failed')throw new Error(get().saveError||'Saving failed. Your edits are kept locally.');}while(get().pending.length);set({saveStatus:'Saved',saveError:''});},
 markHiddenRange:(start,end)=>{const s=get();let removed=0;const ok=s.commit(`Delete person boxes: frames ${start}–${end}`,d=>{removed=deleteGeometryRange(d,s.videoId,s.activeId,start,end,s.project!.videos[s.videoId].frame_count,s.geometry)});if(ok)s.toast(`${removed} boxes deleted. Selected box type absent on frames ${start}–${end}. Ctrl+Z undoes this.`);return ok;},
 hiddenIds:{},
 togglePersonVisibility:(id)=>{const s=get(),hidden=!s.hiddenIds[id];set({hiddenIds:{...s.hiddenIds,[id]:hidden},...(hidden&&s.activeId===id?{activeId:''}:{})});},
 focusPerson:(id)=>{const s=get();if(!s.project?.state.identities[id])return;s.selectPerson(id);set({hiddenIds:Object.fromEntries(Object.keys(s.project.state.identities).map(key=>[key,key!==id]))});},
 showAllPeople:()=>set({hiddenIds:{}}),
 selectPerson:(id)=>{const s=get(),name=boxStyle(s.project?.state.identities[s.activeId],s.geometry).class_name;set({activeId:id,geometry:s.activeId===id?s.geometry:(s.project?orderedGeometryKeys(s.project,id,s.videoId).find(g=>boxStyle(s.project!.state.identities[id],g).class_name===name)||orderedGeometryKeys(s.project,id,s.videoId)[0]:null)||geometryForClass(s.project?.state.identities[id],name),hiddenIds:{...s.hiddenIds,[id]:false}})},
 deletePerson:(id)=>{const s=get();const ok=s.commit('Delete person and all their annotations',d=>{if(!d.identities[id])throw new Error('Person not found');for(const col of ['observations','segments','intervals'] as const)for(const row of Object.values(d[col]))if(row.identity_uuid===id)delete d[col][row.id];for(const link of Object.values(d.links))if(link.source===id||link.target===id)delete d.links[link.id];delete d.identities[id];});if(ok){set({activeId:s.activeId===id?'':s.activeId});s.toast('Person deleted. Press Ctrl+Z to undo.');}return ok;},
 frameTimes:{},
 fillInterpolation:()=>{const s=get();if(!s.activeId)return s.toast('Select a person first');let count=0;const ok=s.commit('Interpolate between keyframes',d=>{count=interpolatePerson(d,s.videoId,s.activeId,s.frameTimes[s.videoId],undefined,s.geometry)});if(ok){const rows=Object.values(s.project!.state.observations).filter(o=>o.video_id===s.videoId&&o.identity_uuid===s.activeId&&getBox(o,s.geometry)),first=Math.min(...rows.map(o=>o.frame_index)),last=Math.max(...rows.map(o=>o.frame_index));const gap=Object.values(s.project!.state.intervals).filter(g=>g.video_id===s.videoId&&g.identity_uuid===s.activeId&&(!g.geometry||g.geometry===s.geometry)&&g.start<=last&&(g.end===null||g.end>=first)).sort((a,b)=>Math.abs(a.start-s.frame)-Math.abs(b.start-s.frame))[0];s.toast(gap?`${count?count+' frames filled. ':''}Frames ${gap.start}–${gap.end??'the end'} are marked hidden. Use Shift+K to interpolate between two boxes, or Restore deleted range to recover that range.`:count?`${count} interpolated frames. Drag any box to correct it; changes save automatically.`:'No frames to fill. Draw or correct a box on each side in the same visible segment.');}},
 project:null,videoId:'',frame:0,activeId:'',geometry:classKey('Person'),saveStatus:'Saved',saveError:'',notice:'',pending:[],history:[],redoStack:[],ready:false,
 toast:(notice)=>{set({notice});window.setTimeout(()=>{if(get().notice===notice)set({notice:''})},5500)},
 load:async(id)=>{
  assertProjectExists(id);
  if(get().settingsSaving)throw new Error('Wait for project settings to finish saving.');
  if(get().pending.length)throw new Error('Save or recover pending edits before switching projects.');
  const [remote,local]=await Promise.all([api<Project>('/projects/'+id),getJournal(id)]);
  assertProjectExists(id);
  const matchingJournal=local?.project?.revision===remote.revision&&same(local?.project?.classes,remote.classes);
  const validGeometry=(geometry:Geometry|undefined)=>geometry?.startsWith('class:')&&!remote.classes?.includes(geometry.slice(6))?classKey(remote.classes?.[0]||'Person'):geometry;
  let position:any=null;try{position=JSON.parse(localStorage.getItem(positionKey(id))||'null')}catch{}
  if(local?.pending?.length){
   // An old recovery checkpoint can predate the optional object catalog.
   local.project.state.object_types??={};
   set({...local,ready:true,saveStatus:'Saved locally',saveError:''});void pump();}
  else{set({project:remote,pending:[],history:matchingJournal?local?.history||[]:[],redoStack:matchingJournal?local?.redoStack||[]:[],videoId:local?.videoId&&remote.videos[local.videoId]?local.videoId:Object.keys(remote.videos)[0]||'',frame:local?.frame||0,activeId:local?.activeId||'',geometry:validGeometry(local?.geometry)||classKey(remote.classes?.[0]||'Person'),ready:true,saveStatus:'Saved',saveError:''});}
  const loaded=get().project;const positionVideo=loaded?.videos[position?.videoId];
  if(positionVideo&&Number.isSafeInteger(position.frame))set({videoId:position.videoId,frame:Math.max(0,Math.min(positionVideo.frame_count-1,position.frame)),activeId:loaded?.state.identities[position.activeId]?position.activeId:'',geometry:typeof position.geometry==='string'&&position.geometry?(local?.pending?.length?position.geometry:validGeometry(position.geometry)!):get().geometry});
  let hiddenIds:Record<string,boolean>={};try{const saved=JSON.parse(localStorage.getItem('frameinsight:visibility:'+id)||'{}');hiddenIds=Object.fromEntries(Object.keys(loaded?.state.identities||{}).map(key=>[key,saved[key]===true]));}catch{}
  set({hiddenIds,...(hiddenIds[get().activeId]?{activeId:''}:{})});

  localStorage.setItem('frameinsight:lastProject',id);
 },
 commit:(label,fn,trackOnly=false)=>commitDomain(label,fn,trackOnly),
 importAnnotations:(label,changes,baseRevision)=>{
  const s=get();if(s.project?.revision!==baseRevision){s.toast('The project changed. Preview the file again.');return false;}
  return commitDomain(label,d=>{for(const c of changes){const collection=d[c.collection] as Record<string,unknown>;if(!same(collection[c.id]??null,c.before))throw new Error('The import preview no longer matches the annotations. Preview again.');if(c.after===null)delete collection[c.id];else collection[c.id]=clone(c.after);}},false,true);
 },
 navigate:(n)=>{const s=get(),v=s.project?.videos[s.videoId];if(!v)return;set({frame:Math.max(0,Math.min(v.frame_count-1,n))});},
 undo:()=>compensate(false),redo:()=>compensate(true),retry:()=>void durableAndPump(),
 newPerson:()=>{
  const s=get();if(!s.videoId)return;
  const selectedName=boxStyle(s.project?.state.identities[s.activeId],s.geometry).class_name;
  const color=unusedBoxColor([...Object.values(s.project?.class_colors||{}),...Object.values(s.project!.state.identities).flatMap(p=>[p.color||trackColor(p.person_id,p.id),...Object.values(p.box_styles||{}).map(style=>style?.color||'')])]);
  const id=uuid(),seg=uuid(),name=s.project?.classes?.includes(selectedName)?selectedName:(s.project?.classes?.[0]||'Person'),geometry=classKey(name),numbers=new Set([...videoIdentityIds(s.project!.state,s.videoId)].map(id=>s.project!.state.identities[id].person_id));let number=1;while(numbers.has(number))number++;const ok=s.commit('New track',d=>{const types=Object.keys(s.project!.state.object_types||{});d.identities[id]={...(types.length===1?{object_type_id:types[0]}:{}),id,person_id:number,name:'Track '+number,class_name:name,color,box_styles:{[geometry]:{class_name:name,color}}};d.segments[seg]={id:seg,video_id:s.videoId,identity_uuid:id,start:s.frame,end:null,status:'verified'};});if(ok)set({activeId:id,geometry,unregisteredTracks:{...s.unregisteredTracks,[id]:true}});
 },
 editObservation:(label,fn,propagate=true,gapStart)=>{
  const s=get();if(!s.activeId||s.hiddenIds[s.activeId]){s.toast('Select a visible person or press N first');return false;}
  let repaired=0;const ok=s.commit(label,d=>{let o=currentObservation(s.project,s.videoId,s.frame,s.activeId);const marker=repairMarker(d,s.videoId,s.activeId,s.geometry,s.frame)||(o&&d.observations[o.id]?.provenance[s.geometry]?.repair_id);if(o)o=d.observations[o.id];
   else{const segment=prepareGeometryFrame(d,s.videoId,s.activeId,s.frame,s.geometry);
    o=emptyObservation(s.videoId,s.frame,s.activeId,segment.id);d.observations[o.id]=o;
   }
   const person=d.identities[s.activeId];
   // Legacy extended tracks keep their original marker until explicit ID conversion.
   if(!legacyExtended(person)){person.box_styles??={};if(!person.box_styles[s.geometry]){const style=boxStyle(person,s.geometry);person.box_styles[s.geometry]={...style,color:s.geometry==='person_visible'&&person.color?person.color:classColor(s.project,style.class_name)};}}
   prepareGeometryFrame(d,s.videoId,s.activeId,s.frame,s.geometry);markCorrected(o,s.geometry);o.review_state='draft';fn(o);
   if(gapStart!==undefined)protectReturnGap(d,s.videoId,s.activeId,s.geometry,gapStart,s.frame-1);
   if(propagate){
    if(marker&&getBox(o,s.geometry)&&!isGeometryGenerated(o,s.geometry)){o.provenance[s.geometry]={origin:'manual',proposal_id:null,human_corrected:false,...o.provenance[s.geometry],repair_id:marker};repaired=repairBetweenNewBoxes(d,s.videoId,s.activeId,s.geometry,s.frame,s.project!.videos[s.videoId].frame_count,s.frameTimes[s.videoId]);}
    interpolatePerson(d,s.videoId,s.activeId,s.frameTimes[s.videoId],s.frame,s.geometry);
   }
  },true);
  if(ok&&repaired)s.toast(`${repaired} frames filled between your replacement boxes. Deleted frames outside them stay hidden. Ctrl+Z undoes this edit.`);
  return ok;
 },
 setBox:(geometry,box,proposal,context)=>{
  let s=get();if(context&&(context.videoId!==s.videoId||context.frame!==s.frame||context.activeId!==s.activeId)){s.toast('Gesture frame changed; edit cancelled for safety');return false;}if(s.geometry!==geometry){set({geometry});s=get();}
  if(box===null&&VISIBLE_ONLY){return s.markHiddenRange(s.frame,s.frame);}
  const old=currentObservation(s.project,s.videoId,s.frame,s.activeId);
  const broken=old?.geometry_link==='equal'&&geometry==='person_visible';
  let gapStart:number|undefined;
  if(context?.skipInterpolation&&box&&!proposal&&!getBox(old,geometry)){
   // Look at the whole track first. The ordinary edit draft can omit generated boxes.
   let previous=-1;
   for(const row of Object.values(s.project!.state.observations)){
    if(row.video_id===s.videoId&&row.identity_uuid===s.activeId&&row.frame_index<s.frame&&getBox(row,geometry))previous=Math.max(previous,row.frame_index);
   }
   if(previous>=0)gapStart=previous+1;
  }
  const ok=s.editObservation(gapStart===undefined?'Edit '+geometry:'Draw returning box after gap',o=>{
   if(geometry==='person_visible'&&o.geometry_link==='equal'){o.geometry_link='independent';o.full_quality='unset';o.occluded=null;}
   o.geometry_link='independent';putBox(o,geometry,box);
   const previous=o.provenance[geometry];
   o.provenance[geometry]=proposal?{origin:'model',proposal_id:proposal.id,human_corrected:false}:{origin:previous?.origin||'manual',proposal_id:previous?.proposal_id||null,human_corrected:!!previous?.proposal_id||previous?.origin==='interpolated'||previous?.origin==='copied'||previous?.origin==='copied_track'||previous?.origin==='model_track'};
   if(geometry==='person_ext'&&box)o.full_quality='estimated';
  },box!==null,gapStart);
  if(broken&&!VISIBLE_ONLY)s.toast('Equal link released. Review full extent quality and occlusion.');
  if(!VISIBLE_ONLY&&geometry==='person_ext'&&box&&!old?.person_visible)set({geometry:'person_visible'});
  return ok;
 },
 equal:()=>{
  const s=get();if(s.geometry.startsWith('class:'))return s.toast('Use Copy to class and choose a target class.');const o=currentObservation(s.project,s.videoId,s.frame,s.activeId);if(!o)return s.toast('Draw a box first');const box=getBox(o,s.geometry)||o.person_ext||o.person_visible;if(!box)return s.toast('Draw a box first');
  s.editObservation('Clear person · A = B',n=>{n.person_ext=[...box];n.person_visible=[...box];n.geometry_link='equal';n.full_quality='observed';n.occluded=false;n.provenance.person_ext=n.provenance.person_ext||{origin:'manual',proposal_id:null,human_corrected:false};n.provenance.person_visible={origin:'manual',proposal_id:null,human_corrected:false};});s.toast((getBox(o,s.geometry)?s.geometry==='person_ext'?'A':'B':o.person_ext?'A':'B')+' is authoritative. A = B; review truncation before approval.');
 },
 copyPrevious:()=>{
  const s=get(),o=currentObservation(s.project,s.videoId,s.frame-1,s.activeId),g=s.geometry;
  if(!getBox(o,g))return s.toast('No box of this type on the previous frame');
  if(getBox(currentObservation(s.project,s.videoId,s.frame,s.activeId),g))return s.toast('This class already has a box here. Move/resize it, or press B and draw to replace it. Copy previous never overwrites a box.');
  s.editObservation('Copy previous '+g,n=>{putBox(n,g,[...getBox(o,g)!]);n.geometry_link='independent';if(g==='person_ext')n.full_quality='estimated';n.provenance[g]={origin:'copied',proposal_id:null,human_corrected:false};});
 },
 approve:()=>{
  const s=get(),o=currentObservation(s.project,s.videoId,s.frame,s.activeId);if(!o){s.toast('Draw the observation first');return false;}const errors=observationIssues(o);if(s.project!.state.segments[o.segment_id].status!=='verified')errors.push('Resolve the returning identity first');if(errors.length){s.toast(errors.join(' · '));return false;}
  return s.commit('Approve observation',d=>{d.observations[o.id].review_state='approved';});
 },
 assignPerson:(target,personId,className,color,chosenGeometry)=>{const s=get();if(target!==s.activeId||trackIdConflict(s.project!.state,s.activeId,personId)){s.toast('That ID belongs to another track. Choose a different ID.');return false;}const g=chosenGeometry||geometryForClass(s.project?.state.identities[target],className),sourceGeometry=s.project&&legacyExtended(s.project.state.identities[s.activeId])?'person_ext':s.geometry;const reconnect=s.activeId!==target&&s.project&&Object.values(s.project.state.observations).some(o=>o.identity_uuid===target&&getBox(o,g));const ok=s.commit('Assign existing track / class / color',d=>{assignPersonInDomain(d,s.activeId,target,s.videoId,s.frame,personId,className,color,g,sourceGeometry);if(reconnect)interpolatePerson(d,s.videoId,target,s.frameTimes[s.videoId],s.frame,geometryForClass(d.identities[target],className))});if(ok){set({unregisteredTracks:{...get().unregisteredTracks,[s.activeId]:false}});get().selectPerson(target);set({geometry:geometryForClass(get().project!.state.identities[target],className)});}return ok;},
 rename:(id,n)=>{const s=get();if(n!==null&&(!Number.isSafeInteger(n)||n<=0)){s.toast('Person ID must be a positive integer');return;}s.commit('Rename person ID',d=>{if(n!==null&&trackIdConflict(d,id,n))throw new Error('That ID is already assigned. Choose a different ID.');d.identities[id].person_id=n;});},
}));
async function getJournal(id:string){return readRecovery(id);}
function compensate(redo:boolean){
 const s=useStore.getState(),stack=redo?s.redoStack:s.history,original=stack.at(-1);if(!original||!s.project)return;if(deletedProjects.has(s.project.id)){s.toast('This project was deleted. Return to your projects.');return;}if(s.settingsSaving){s.toast('Wait for project settings to finish saving.');return;}
 const changes=original.changes.map(c=>({...c,before:c.after,after:c.before}));
 const state:Domain={...s.project.state};const copied=new Set<keyof Domain>();
 for(const c of changes){if(!same(state[c.collection][c.id]??null,c.before)){s.toast('Undo history does not match current data. Reload to review server changes.');return;}if(!copied.has(c.collection)){(state as any)[c.collection]={...state[c.collection]};copied.add(c.collection);}if(c.after===null)delete state[c.collection][c.id];else (state[c.collection] as any)[c.id]=clone(c.after);}
 const op:Operation={...original,id:uuid(),base_revision:s.project.revision,label:((redo?'Redo ':'Undo ')+original.label).slice(0,200),compensates:original.id,changes};
 queue(op,state,redo?[...s.history,op]:s.history.slice(0,-1),redo?s.redoStack.slice(0,-1):[...s.redoStack,op]);
 if(original.video_id)useStore.setState({videoId:original.video_id,frame:original.frame_index||0});
 const affected=changes.find(c=>c.collection==='observations');const identity=affected?.after?.identity_uuid||affected?.before?.identity_uuid;if(identity&&state.identities[identity])useStore.getState().selectPerson(identity);else if(!state.identities[s.activeId])useStore.setState({activeId:Object.keys(state.identities)[0]||''});
}
window.addEventListener('online',()=>void pump());
window.addEventListener('beforeunload',e=>{if(useStore.getState().saveStatus==='Saving'||useStore.getState().settingsSaving){e.preventDefault();}});
setInterval(()=>{const s=useStore.getState();if(s.pending.length&&s.saveStatus!=='Save failed')void pump();},3000);

// Cursor changes do not modify annotations. Persist only this tiny position record;
// cloning the entire durable edit journal on F/D stalls large completed projects.
useStore.subscribe((s,previous)=>{if(!s.project)return;if(s.project.id===previous.project?.id&&s.videoId===previous.videoId&&s.frame===previous.frame&&s.activeId===previous.activeId&&s.geometry===previous.geometry)return;try{localStorage.setItem(positionKey(s.project.id),JSON.stringify({videoId:s.videoId,frame:s.frame,activeId:s.activeId,geometry:s.geometry}))}catch{/* Losing a cursor position must not affect annotation saves. */}});

useStore.subscribe((s,previous)=>{if(!s.project||s.hiddenIds===previous.hiddenIds)return;try{localStorage.setItem('frameinsight:visibility:'+s.project.id,JSON.stringify(s.hiddenIds))}catch{}});
