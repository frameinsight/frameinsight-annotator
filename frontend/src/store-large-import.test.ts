import {beforeAll,afterAll,it,expect,vi} from 'vitest';
import {type Change,type Project,emptyObservation} from './types';
const mocks=vi.hoisted(()=>({post:vi.fn(async()=>({})),records:new Map<string,any>()}));
vi.mock('./api',()=>({api:vi.fn(),post:mocks.post}));
vi.mock('idb-keyval',()=>({get:vi.fn(async(k:string)=>mocks.records.get(k)),set:vi.fn(async(k:string,v:any)=>{mocks.records.set(k,structuredClone(v))}),del:vi.fn(async(k:string)=>{mocks.records.delete(k)}),keys:vi.fn(async()=>[...mocks.records.keys()])}));
let useStore:typeof import('./store').useStore;
beforeAll(async()=>{vi.stubGlobal('window',{addEventListener:vi.fn(),setTimeout:vi.fn()});vi.stubGlobal('localStorage',{getItem:vi.fn(()=>null),setItem:vi.fn(),removeItem:vi.fn()});vi.stubGlobal('setInterval',vi.fn());({useStore}=await import('./store'));});
afterAll(()=>vi.unstubAllGlobals());
function fixture(){
 const project:Project={id:'large-import',name:'Large',revision:0,classes:['A'],videos:{v:{id:'v',name:'clip.mp4',width:640,height:360,frame_count:50001,nominal_fps:25,status:'ready',source_hash:'test',stream_index:0,session:''}},state:{identities:{},segments:{},observations:{},intervals:{},links:{},reviews:{},object_types:{},proposal_reviews:{}}};
 const changes:Change[]=[{collection:'identities',id:'p',before:null,after:{id:'p',person_id:7,name:'Track 7',box_styles:{'class:A':{class_name:'A',color:'#38bdf8'}}}},{collection:'segments',id:'s',before:null,after:{id:'s',video_id:'v',identity_uuid:'p',start:0,end:50000,status:'verified'}}];
 for(let frame=0;frame<=50000;frame++){const row=emptyObservation('v',frame,'p','s');row.id='box'+frame;row.boxes={'class:A':[10,10,30,40]};changes.push({collection:'observations',id:row.id,before:null,after:row});}
 useStore.setState({project,videoId:'v',frame:0,activeId:'',geometry:'class:A',pending:[],history:[],redoStack:[],hiddenIds:{},saveStatus:'Saved',saveError:'',settingsSaving:false});
 return {project,changes};
}
it('imports 50,001 boxes, retries one operation, recovers after reload, and undoes/redoes the complete import',async()=>{
 const {project,changes}=fixture();mocks.post.mockClear();mocks.post.mockRejectedValueOnce(new Error('Temporary save outage'));
 expect(useStore.getState().importAnnotations('Import JSON annotations',changes,0)).toBe(true);
 await expect(useStore.getState().saveNow()).rejects.toThrow('Temporary save outage');
 expect(Object.keys(useStore.getState().project!.state.observations)).toHaveLength(50001);expect(useStore.getState().pending).toHaveLength(1);
 const first=(mocks.post.mock.calls[0] as any[])[1];await useStore.getState().saveNow();
 expect((mocks.post.mock.calls[1] as any[])[1].id).toBe(first.id);expect(useStore.getState().history).toHaveLength(1);
 const {readRecovery}=await import('./recovery-journal');const recovered=await readRecovery(project.id);expect(Object.keys(recovered.project.state.observations)).toHaveLength(50001);
 useStore.setState(recovered);useStore.getState().undo();await useStore.getState().saveNow();expect(useStore.getState().project!.state).toEqual(project.state);
 useStore.getState().redo();await useStore.getState().saveNow();
 const state=useStore.getState().project!.state;expect(Object.keys(state.observations)).toHaveLength(50001);expect(state.observations.box50000.frame_index).toBe(50000);expect(state.observations.box50000.boxes).toEqual({'class:A':[10,10,30,40]});expect(state.identities.p.person_id).toBe(7);
 expect(mocks.post.mock.calls.map((args:any[])=>args[0])).toEqual(Array(4).fill('/projects/large-import/operations/annotation-import'));
 expect((mocks.post.mock.calls[2] as any[])[1].compensates).toBe(first.id);expect((mocks.post.mock.calls[3] as any[])[1].compensates).toBe((mocks.post.mock.calls[2] as any[])[1].id);
},60000);
it('stale import previews and ordinary large edits leave state and pending saves unchanged',()=>{
 const {project,changes}=fixture();expect(useStore.getState().importAnnotations('Import JSON',changes,1)).toBe(false);expect(useStore.getState().project).toBe(project);expect(useStore.getState().pending).toEqual([]);
 expect(useStore.getState().commit('Ordinary huge edit',d=>{for(const c of changes)(d[c.collection] as any)[c.id]=c.after})).toBe(false);expect(useStore.getState().notice).toContain('50,000');expect(useStore.getState().project).toBe(project);
},30000);
it('rejects an import near the byte limit before changing local state so Undo metadata will always fit',()=>{
 const {project,changes}=fixture();const size=vi.spyOn(Blob.prototype,'size','get').mockReturnValue(256*1024*1024-1);
 try{expect(useStore.getState().importAnnotations('Import JSON',changes.slice(0,3),0)).toBe(false);expect(useStore.getState().project).toBe(project);expect(useStore.getState().pending).toEqual([]);expect(useStore.getState().notice).toContain('Nothing was changed');}finally{size.mockRestore()}
});
it('repeated compensation of a maximum-length import label remains saveable',async()=>{
 const {changes}=fixture();mocks.post.mockClear();
 expect(useStore.getState().importAnnotations('Import '+ 'x'.repeat(193),changes.slice(0,3),0)).toBe(true);await useStore.getState().saveNow();
 for(let n=0;n<4;n++){useStore.getState().undo();await useStore.getState().saveNow();useStore.getState().redo();await useStore.getState().saveNow();}
 expect(mocks.post.mock.calls.every((args:any[])=>args[1].label.length<=200)).toBe(true);
});
