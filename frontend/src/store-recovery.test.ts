import {beforeAll,beforeEach,afterAll,describe,it,expect,vi} from 'vitest';
import {deleteGeometryRange} from './hidden-range';
import {interpolatePerson} from './interpolation';
import {classKey,getBox,emptyObservation,type Change,type Domain,type Operation,type Project,type Video} from './types';

const mocks=vi.hoisted(()=>({post:vi.fn(async()=>({})),set:vi.fn(async()=>{})}));
vi.mock('./api',()=>({api:vi.fn(),post:mocks.post}));
vi.mock('idb-keyval',()=>({keys:vi.fn(async()=>[]),get:vi.fn(),set:mocks.set,del:vi.fn()}));
let useStore:typeof import('./store').useStore;
const clone=<T,>(value:T):T=>structuredClone(value);
function fixture(){
 const state:Domain={identities:{p:{id:'p',person_id:7,name:'Person 7'}},segments:{s:{id:'s',video_id:'v',identity_uuid:'p',start:0,end:null,status:'verified'}},observations:{},intervals:{},reviews:{},links:{},object_types:{},proposal_reviews:{}};
 for(const frame of [0,10]){const o=emptyObservation('v',frame,'p','s');o.person_visible=[100+frame*10,80,150+frame*10,240];o.person_ext=[95+frame*10,70,160+frame*10,310];o.provenance.person_visible={origin:'manual',proposal_id:null,human_corrected:false};state.observations[o.id]=o;}
 interpolatePerson(state,'v','p');const before=clone(state);deleteGeometryRange(state,'v','p',4,6,20,'person_visible');
 const changes:Change[]=[];for(const collection of Object.keys(before) as (keyof Domain)[])for(const id of new Set([...Object.keys(before[collection]),...Object.keys(state[collection])]))if(JSON.stringify(before[collection][id])!==JSON.stringify(state[collection][id]))changes.push({collection,id,before:before[collection][id]??null,after:state[collection][id]??null});
 const deletion:Operation={id:'deleted',label:'Delete frames',base_revision:0,video_id:'v',frame_index:5,changes};
 const project:Project={id:'project',name:'Recovery test',revision:1,state,classes:['person_visible'],videos:{v:{id:'v',width:640,height:360,frame_count:20,status:'ready'} as Video}};
 return {project,deletion};
}
beforeAll(async()=>{
 vi.stubGlobal('window',{addEventListener:vi.fn(),setTimeout:vi.fn()});
 vi.stubGlobal('localStorage',{getItem:vi.fn(()=>null),setItem:vi.fn(),removeItem:vi.fn()});
 vi.stubGlobal('setInterval',vi.fn());
 ({useStore}=await import('./store'));
});
afterAll(()=>vi.unstubAllGlobals());
beforeEach(async()=>{
 if(useStore.getState().pending.length)await useStore.getState().saveNow();
 mocks.post.mockClear();mocks.set.mockClear();const {project}=fixture();
 useStore.setState({project,videoId:'v',frame:5,activeId:'p',geometry:'person_visible',history:[],pending:[],redoStack:[],saveStatus:'Saved',saveError:'',notice:'',hiddenIds:{},frameTimes:{},ready:true});
});
describe('recovery as one saved undoable action',()=>{
 it('previews without writes, saves one operation, and undo/redo restore the exact domain',async()=>{
  const before=clone(useStore.getState().project!);expect(useStore.getState().previewRestoreRange(4,6,'interpolate')).toMatchObject({canRestore:true,restoredBoxes:3,anchorFrames:[3,7]});
  expect(useStore.getState().project).toEqual(before);expect(mocks.post).not.toHaveBeenCalled();expect(mocks.set).not.toHaveBeenCalled();
  expect(useStore.getState().restoreRange(4,6,'interpolate')).toBe(true);expect(useStore.getState().history).toHaveLength(1);expect(useStore.getState().pending).toHaveLength(1);expect(useStore.getState().project!.revision).toBe(before.revision+1);
  const restored=clone(useStore.getState().project!.state);await useStore.getState().saveNow();expect(mocks.post).toHaveBeenCalledTimes(1);expect(useStore.getState().pending).toHaveLength(0);
  useStore.getState().undo();await useStore.getState().saveNow();expect(useStore.getState().project!.state).toEqual(before.state);
  useStore.getState().redo();await useStore.getState().saveNow();expect(useStore.getState().project!.state).toEqual(restored);expect(mocks.post).toHaveBeenCalledTimes(3);
 });
 it('recovers from persistent history without adding old operations to local undo',async()=>{
  const {project,deletion}=fixture();useStore.setState({project});const before=clone(project.state);
  expect(useStore.getState().previewRestoreRange(4,6,'original').canRestore).toBe(false);
  expect(useStore.getState().previewRestoreRange(4,6,'original',[deletion]).restoredBoxes).toBe(3);
  expect(useStore.getState().restoreRange(4,6,'original',[deletion])).toBe(true);expect(useStore.getState().history).toHaveLength(1);expect(useStore.getState().history[0].id).not.toBe('deleted');
  await useStore.getState().saveNow();useStore.getState().undo();await useStore.getState().saveNow();expect(useStore.getState().project!.state).toEqual(before);
 });
 it('failed recovery keeps revision, undo and save queue unchanged and K explains the barrier',async()=>{
  const before=clone(useStore.getState().project!);expect(useStore.getState().restoreRange(5,5,'interpolate')).toBe(false);expect(useStore.getState().notice).toContain('outside');
  expect(useStore.getState().project).toEqual(before);expect(useStore.getState().pending).toEqual([]);expect(useStore.getState().history).toEqual([]);
  useStore.getState().fillInterpolation();expect(useStore.getState().notice).toContain('Restore deleted range');expect(Object.values(useStore.getState().project!.state.observations).some(o=>o.frame_index>=4&&o.frame_index<=6&&o.person_visible)).toBe(false);expect(useStore.getState().project!.state.intervals).toEqual(before.state.intervals);await useStore.getState().saveNow();
 });
 it('assigns the smallest unused positive ID while preserving existing IDs and legacy drafts',async()=>{
  const project=clone(useStore.getState().project!);project.state.identities.three={id:'three',person_id:3,name:'Existing'};project.state.identities.draft={id:'draft',person_id:null,name:'Legacy draft'};useStore.setState({project});
  useStore.getState().newPerson();const first=useStore.getState().activeId;expect(useStore.getState().project!.state.identities[first]).toMatchObject({person_id:1,name:'Track 1'});await useStore.getState().saveNow();
  useStore.getState().newPerson();const second=useStore.getState().activeId;expect(useStore.getState().project!.state.identities[second]).toMatchObject({person_id:2,name:'Track 2'});await useStore.getState().saveNow();
  const current=useStore.getState();expect(current.project!.state.identities[first].color).not.toBe(current.project!.state.identities[second].color);
  const before=clone(current.project!);expect(current.assignPerson(first,1,'Person','#38bdf8')).toBe(false);expect(useStore.getState().project).toEqual(before);
  expect(current.assignPerson(second,1,'Person','#38bdf8')).toBe(false);expect(useStore.getState().project).toEqual(before);
  for(const id of ['p','three','draft'])expect(useStore.getState().project!.state.identities[id]).toEqual(project.state.identities[id]);
 });
 it('starts each video at ID 1 and allows editing IDs without changing other videos',async()=>{
  const store=useStore.getState();store.newPerson();await useStore.getState().saveNow();
  const first=clone(useStore.getState().project!),firstId=useStore.getState().activeId;
  expect(first.state.identities[firstId].person_id).toBe(1);
  const project=clone(first);project.videos.other={...project.videos.v,id:'other'};
  useStore.setState({project,videoId:'other',frame:0,activeId:''});
  useStore.getState().newPerson();const second=useStore.getState().activeId;
  expect(useStore.getState().project!.state.identities[second].person_id).toBe(1);
  expect(useStore.getState().assignPerson(second,7,'person_visible','#38bdf8')).toBe(true);
  await useStore.getState().saveNow();
  expect(useStore.getState().project!.state.identities.p).toEqual(first.state.identities.p);
  useStore.getState().newPerson();const third=useStore.getState().activeId;
  expect(useStore.getState().assignPerson(third,7,'person_visible','#38bdf8')).toBe(false);
  await useStore.getState().saveNow();
  useStore.getState().undo();await useStore.getState().saveNow();
  useStore.getState().redo();await useStore.getState().saveNow();
  expect(useStore.getState().project!.state.identities[firstId]).toEqual(first.state.identities[firstId]);
  expect(useStore.getState().project!.state.identities[second].person_id).toBe(7);
 });
 it('rejects an oversized recovery without stranding the save queue, then saves a small edit',async()=>{
  const project=clone(useStore.getState().project!);project.videos.v.frame_count=50002;
  project.state.observations=Object.fromEntries(Object.entries(project.state.observations).filter(([,o])=>o.frame_index===0||o.frame_index===10));
  Object.values(project.state.observations).find(o=>o.frame_index===10)!.frame_index=50001;
  const gap=Object.values(project.state.intervals)[0];gap.start=1;gap.end=50000;useStore.setState({project});
  expect(useStore.getState().restoreRange(1,50000,'interpolate')).toBe(false);expect(useStore.getState().notice).toContain('50,000');expect(useStore.getState().project).toEqual(project);expect(useStore.getState().pending).toEqual([]);expect(useStore.getState().history).toEqual([]);expect(mocks.post).not.toHaveBeenCalled();
  useStore.getState().newPerson();await useStore.getState().saveNow();expect(useStore.getState().pending).toEqual([]);expect(useStore.getState().saveStatus).toBe('Saved');expect(mocks.post).toHaveBeenCalledTimes(1);expect(useStore.getState().project!.revision).toBe(project.revision+1);
 });
 it('creates dynamic class tracks, switches classes without writes and resolves legacy aliases when selecting tracks',async()=>{
  const s=useStore.getState();s.newPerson();const id=useStore.getState().activeId;expect(useStore.getState().geometry).toBe(classKey('person_visible'));useStore.getState().setBox(classKey('person_visible'),[100,80,180,240]);useStore.getState().navigate(10);useStore.getState().setBox(classKey('person_visible'),[200,80,280,240]);await useStore.getState().saveNow();
  const saved=clone(useStore.getState().project!),count=mocks.post.mock.calls.length;useStore.getState().selectClass('Head');expect(useStore.getState().geometry).toBe(classKey('Head'));expect(useStore.getState().project).toEqual(saved);expect(mocks.post).toHaveBeenCalledTimes(count);
  useStore.getState().setBox(classKey('Head'),[220,70,260,120]);await useStore.getState().saveNow();const o=Object.values(useStore.getState().project!.state.observations).find(o=>o.identity_uuid===id&&o.frame_index===10)!;expect(o.person_visible).toBeNull();expect(o.person_ext).toBeNull();expect(Object.keys(o.boxes!)).toEqual([classKey('person_visible'),classKey('Head')]);
  useStore.getState().selectClass('person_visible');useStore.getState().selectPerson('p');expect(useStore.getState().geometry).toBe('person_visible');useStore.getState().selectPerson(id);expect(useStore.getState().geometry).toBe(classKey('person_visible'));
  useStore.getState().focusPerson('p');expect(useStore.getState().geometry).toBe('person_visible');expect(useStore.getState().hiddenIds[id]).toBe(true);
  expect(mocks.set.mock.calls.some((args:any[])=>args[1]?.changes?.some((change:any)=>change.after?.boxes?.[classKey('Head')]))).toBe(true);
 });
 it('keeps the chosen catalog class for new tracks and falls back when it is absent',async()=>{
  const project=clone(useStore.getState().project!);project.classes=['Torso','Face'];useStore.setState({project});useStore.getState().selectClass('Face');useStore.getState().newPerson();expect(useStore.getState().geometry).toBe(classKey('Face'));expect(useStore.getState().project!.state.identities[useStore.getState().activeId].name).toBe('Track 1');await useStore.getState().saveNow();
  useStore.getState().selectClass('Unlisted');useStore.getState().newPerson();expect(useStore.getState().geometry).toBe(classKey('Torso'));await useStore.getState().saveNow();
 });
 it('copies a selected class as one undoable save and never replaces current target corrections',async()=>{
  useStore.getState().newPerson();const id=useStore.getState().activeId,g=classKey('person_visible');useStore.getState().setBox(g,[100,80,180,240]);useStore.getState().navigate(10);useStore.getState().setBox(g,[200,80,280,240]);await useStore.getState().saveNow();const before=clone(useStore.getState().project!.state),history=useStore.getState().history.length;
  expect(useStore.getState().copyClassTrack(g,'Outline')).toBe(true);expect(useStore.getState().geometry).toBe(classKey('Outline'));expect(useStore.getState().history).toHaveLength(history+1);await useStore.getState().saveNow();expect(Object.values(useStore.getState().project!.state.observations).filter(o=>o.identity_uuid===id&&getBox(o,classKey('Outline')))).toHaveLength(6);
  useStore.getState().undo();await useStore.getState().saveNow();expect(useStore.getState().project!.state).toEqual(before);
 });
 it('changing the selected class through ID Save moves only that class and is exactly undoable',async()=>{
  useStore.getState().newPerson();const id=useStore.getState().activeId;useStore.getState().setBox(classKey('person_visible'),[100,80,180,240]);useStore.getState().selectClass('Head');useStore.getState().setBox(classKey('Head'),[110,70,150,120]);await useStore.getState().saveNow();const before=clone(useStore.getState().project!.state);
  expect(useStore.getState().assignPerson(id,useStore.getState().project!.state.identities[id].person_id,'Face','#aabbcc')).toBe(true);await useStore.getState().saveNow();const o=Object.values(useStore.getState().project!.state.observations).find(o=>o.identity_uuid===id)!;expect(getBox(o,classKey('Head'))).toBeNull();expect(getBox(o,classKey('Face'))).toEqual([110,70,150,120]);expect(getBox(o,classKey('person_visible'))).toEqual([100,80,180,240]);useStore.getState().undo();await useStore.getState().saveNow();expect(useStore.getState().project!.state).toEqual(before);
 });
});

 describe('automatic filling of replacement boxes in a deleted range',()=>{
  for(const reverse of [false,true])it(`fills only between two new endpoints (${reverse?'backward':'forward'}), survives fresh state and is one undo`,async()=>{
   const s=()=>useStore.getState(),at=(f:number)=>Object.values(s().project!.state.observations).find(o=>o.identity_uuid==='p'&&o.frame_index===f);
   s().markHiddenRange(2,8);await s().saveNow();
   s().navigate(reverse?7:3);s().setBox('person_visible',[130,80,180,240]);await s().saveNow();
   for(const f of [2,4,5,6,8])expect(getBox(at(f),'person_visible')).toBeNull();
   const first=clone(s().project!.state),saved=clone(s().project!);useStore.setState({project:saved,history:[],redoStack:[]});
   s().navigate(reverse?3:7);s().setBox('person_visible',[230,80,280,240]);await s().saveNow();
   expect(at(5)!.person_visible).toEqual([180,80,230,240]);expect(at(5)!.provenance.person_visible?.origin).toBe('interpolated');
   for(const f of [2,8])expect(getBox(at(f),'person_visible')).toBeNull();
   expect(s().history).toHaveLength(1);const complete=clone(s().project!.state);s().undo();await s().saveNow();expect(s().project!.state).toEqual(first);s().redo();await s().saveNow();expect(s().project!.state).toEqual(complete);
  });
  it('does not reconnect a fresh deletion using old replacement anchors',async()=>{
   const s=()=>useStore.getState(),at=(f:number)=>Object.values(s().project!.state.observations).find(o=>o.identity_uuid==='p'&&o.frame_index===f);
   s().markHiddenRange(2,8);s().navigate(2);s().setBox('person_visible',[120,80,180,240]);s().navigate(8);s().setBox('person_visible',[180,80,240,240]);await s().saveNow();
   s().markHiddenRange(3,7);s().navigate(5);s().setBox('person_visible',[200,80,260,240]);await s().saveNow();
   for(const f of [3,4,6,7])expect(getBox(at(f),'person_visible')).toBeNull();
   s().navigate(2);s().setBox('person_visible',[110,80,180,240]);await s().saveNow();for(const f of [3,4,6,7])expect(getBox(at(f),'person_visible')).toBeNull();
  });
 });

it('automatically fills legacy overlapping deletions whose fragments have different repair markers',async()=>{
 const s=()=>useStore.getState(),project=clone(s().project!),d=project.state;
 deleteGeometryRange(d,'v','p',2,8,20,'person_visible');
 const gap=Object.values(d.intervals).find(g=>g.start===2)!;delete gap.repair_id;
 for(const [id,start,end] of [['legacy-left',3,4],['legacy-right',6,7]] as [string,number,number][]){d.intervals[id]={...gap,id,start,end};}
 useStore.setState({project});s().navigate(3);s().setBox('person_visible',[130,80,180,240]);await s().saveNow();
 s().navigate(7);s().setBox('person_visible',[230,80,280,240]);await s().saveNow();
 const at=(f:number)=>Object.values(s().project!.state.observations).find(o=>o.identity_uuid==='p'&&o.frame_index===f);
 expect(getBox(at(5),'person_visible')).toEqual([180,80,230,240]);
 for(const f of [2,8])expect(getBox(at(f),'person_visible')).toBeNull();
});

it('editing an already drawn boundary repairs saved legacy overlaps and remains undoable',async()=>{
 const s=()=>useStore.getState(),project=clone(s().project!),d=project.state;
 deleteGeometryRange(d,'v','p',2,8,20,'person_visible');d.intervals={};
 for(const [id,start,end,repair_id] of [['left',2,2,'whole'],['middle',4,6,'whole'],['right',8,8,'whole'],['overlap-a',4,4,'old-a'],['overlap-b',6,6,'old-b']] as [string,number,number,string][])d.intervals[id]={id,start,end,repair_id,video_id:'v',identity_uuid:'p',geometry:'person_visible',reason:'unknown',evidence_note:''};
 for(const [frame,x,repair_id] of [[3,130,'old-a'],[7,230,'old-b']] as [number,number,string][]){const row=emptyObservation('v',frame,'p','s');row.person_visible=[x,80,x+50,240];row.provenance.person_visible={origin:'manual',proposal_id:null,human_corrected:false,repair_id};d.observations[row.id]=row;}
 useStore.setState({project});const before=clone(d);s().navigate(7);s().setBox('person_visible',[230,80,280,240]);await s().saveNow();
 const at=(f:number)=>Object.values(s().project!.state.observations).find(o=>o.identity_uuid==='p'&&o.frame_index===f);expect(getBox(at(5),'person_visible')).toEqual([180,80,230,240]);
 for(const f of [2,8])expect(getBox(at(f),'person_visible')).toBeNull();s().undo();await s().saveNow();expect(s().project!.state).toEqual(before);
});

describe('one-draw interpolation skip',()=>{
 const s=()=>useStore.getState();
 const at=(f:number)=>Object.values(s().project!.state.observations).find(o=>o.frame_index===f&&o.identity_uuid==='p');
 function returning(frame:number){
  s().navigate(frame);
  s().setBox('person_visible',[200,80,260,240],undefined,{frame,activeId:'p',videoId:'v',skipInterpolation:true});
 }
 it('keeps both endpoints, preserves other classes, and survives corrections and undo',async()=>{
  s().navigate(15);s().setBox('person_ext',[150,80,260,300]);
  const before=clone(s().project!.state);
  returning(16);await s().saveNow();
  expect(getBox(at(16),'person_visible')).toBeTruthy();
  for(let f=11;f<=15;f++)expect(getBox(at(f),'person_visible')).toBeNull();
  expect(getBox(at(13),'person_ext')).toBeTruthy();
  s().undo();await s().saveNow();expect(s().project!.state).toEqual(before);
  s().redo();s().navigate(19);s().setBox('person_visible',[240,80,300,240]);
  s().navigate(16);s().setBox('person_visible',[205,80,265,240]);s().fillInterpolation();
  expect(getBox(at(17),'person_visible')).toBeTruthy();
  expect(getBox(at(10),'person_visible')).toBeTruthy();
  expect(getBox(at(13),'person_visible')).toBeNull();
  await s().saveNow();
 });
 it('separates two returns inside a prior deletion without disabling later repair',async()=>{
  s().markHiddenRange(1,9);
  s().navigate(2);s().setBox('person_visible',[120,80,180,240]);
  returning(6);
  s().navigate(9);s().setBox('person_visible',[240,80,300,240]);
  s().navigate(2);s().setBox('person_visible',[125,80,185,240]);
  await s().saveNow();
  for(const f of [1,3,4,5])expect(getBox(at(f),'person_visible')).toBeNull();
  for(const f of [2,6,7,8,9])expect(getBox(at(f),'person_visible')).toBeTruthy();
 });
});
