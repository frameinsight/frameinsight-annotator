import {test,expect,type Page,type APIRequestContext} from '../../frontend/node_modules/@playwright/test';
import {randomUUID} from 'node:crypto';
import {mkdirSync} from 'node:fs';
import {selectOption} from './select';

type Setup={pid:string;videos:string[];tracks:string[];cameras:any[];session:any;ledgers:any[][]};
const fail=async(r:any)=>{expect(r.ok(),await r.text()).toBeTruthy();return r.json();};
async function setup(request:APIRequestContext,count=2,seed=true,offsets:number[]=[]):Promise<Setup>{
 const project=await fail(await request.post('/api/projects',{data:{name:'Multi-camera browser '+Date.now(),classes:['Visible','Extended']}}));
 const pid=project.id,videos:string[]=[],tracks:string[]=[],ledgers:any[][]=[];
 for(let i=0;i<count;i++){
  const video=await fail(await request.post(`/api/projects/${pid}/videos/local`,{data:{path:'tests/fixtures/numbered.mp4'}}));videos.push(video.video_id);
  await expect.poll(async()=>(await(await request.get('/api/projects/'+pid)).json()).videos[video.video_id].status).toBe('ready');
  const ledger=await fail(await request.get(`/api/videos/${video.video_id}/ledger`));ledgers.push(ledger);
  if(seed){const identity=randomUUID(),segment=randomUUID();tracks.push(identity);const current=await fail(await request.get('/api/projects/'+pid));
   const rows=[{collection:'identities',id:identity,before:null,after:{id:identity,person_id:1,name:'Track 1',class_name:'Visible',color:'#22d3ee',box_styles:{'class:Visible':{class_name:'Visible',color:'#22d3ee'}}}},{collection:'segments',id:segment,before:null,after:{id:segment,video_id:video.video_id,identity_uuid:identity,start:0,end:null,status:'verified'}},...ledger.map((_:any,f:number)=>{const id=randomUUID();return {collection:'observations',id,before:null,after:{id,video_id:video.video_id,frame_index:f,identity_uuid:identity,segment_id:segment,person_visible:null,person_ext:null,boxes:{'class:Visible':[100+i*30,80,200+i*30,300]},full_quality:'unknown',occluded:null,truncated:null,geometry_link:'independent',review_state:'draft',evidence_note:'',provenance:{'class:Visible':{origin:'manual',proposal_id:null,human_corrected:true}}}};})];
   await fail(await request.post(`/api/projects/${pid}/operations`,{data:{id:randomUUID(),base_revision:current.revision,label:'Seed camera browser test',video_id:video.video_id,frame_index:0,changes:rows}}));
  }
 }
 const cameras=videos.map((video_id,i)=>({id:randomUUID(),name:`Camera ${i+1}`,video_id,offset_seconds:offsets[i]||0}));
 const session=await fail(await request.post(`/api/projects/${pid}/camera-sessions`,{data:{name:'Room together '+Date.now(),cameras}}));
 return {pid,videos,tracks,cameras,session,ledgers};
}
async function open(page:Page,s:Setup){
 await page.route('**/api/updates/check*',route=>route.fulfill({json:{status:'current',current_version:'test',can_install:false}}));
 await page.goto('/');await page.getByTestId('open-project-'+s.pid).click();await page.getByTestId('open-session-'+s.session.id).click();await expect(page.getByTestId('multicamera-workspace')).toBeVisible();await expect(page.getByTestId('canvas')).toHaveAttribute('data-frame','0');
}
async function state(request:APIRequestContext,s:Setup){return fail(await request.get('/api/projects/'+s.pid));}
async function session(request:APIRequestContext,s:Setup){return fail(await request.get('/api/camera-sessions/'+s.session.id));}
async function person(page:Page,id=1){await page.getByRole('button',{name:'New shared person',exact:true}).click();await page.getByLabel('Person ID',{exact:true}).fill(String(id));await page.getByRole('button',{name:'Save person',exact:true}).click();await expect(page.getByRole('dialog')).toHaveCount(0);}
async function assign(page:Page,track=1,personId=1){await page.getByRole('button',{name:`Assign track ${track} to person`,exact:true}).click();await selectOption(page,'Shared person for track',`Person ${personId}`);await page.getByRole('button',{name:'Save assignment',exact:true}).click();await expect(page.getByRole('dialog')).toHaveCount(0);}
async function draw(page:Page,a:number[],b:number[]){const transform=await page.getByTestId('canvas').evaluate(element=>{const rect=element.getBoundingClientRect();return {x:rect.x+Number(element.getAttribute('data-offset-x')),y:rect.y+Number(element.getAttribute('data-offset-y')),scale:Number(element.getAttribute('data-scale'))};});await page.mouse.move(transform.x+a[0]*transform.scale,transform.y+a[1]*transform.scale);await page.mouse.down();await page.mouse.move(transform.x+b[0]*transform.scale,transform.y+b[1]*transform.scale,{steps:6});await page.mouse.up();}

test('explicit workflow choice creates a four-camera grid and preserves single-video annotation state',async({page,request})=>{
 const s=await setup(request,4);const before=await state(request,s);await page.goto('/');await page.getByTestId('open-project-'+s.pid).click();await page.getByRole('button',{name:'New video',exact:true}).click();await expect(page.getByRole('button',{name:/^Single video/})).toBeVisible();await page.getByRole('button',{name:/^Multiple cameras/}).click();await page.getByLabel('Camera session name').fill('Four views');
 for(const id of s.videos)await page.getByRole('checkbox',{name:new RegExp('Use camera video .* '+id)}).check();
 await page.getByRole('button',{name:'Create camera session',exact:true}).click();await expect(page.getByTestId('multicamera-workspace')).toBeVisible();await expect(page.locator('.mc-tile')).toHaveCount(4);await expect(page.getByTestId('canvas')).toHaveAttribute('data-frame','0');expect((await state(request,s)).state).toEqual(before.state);
 await person(page,1);for(let index=0;index<4;index++){await page.locator('.mc-camera-select').filter({hasText:`Camera ${index+1}`}).click();await assign(page,1,1);}mkdirSync('../.frameinsight/qa',{recursive:true});await page.screenshot({path:'../.frameinsight/qa/multicam-3.11.0.png'});
 const workspace=await page.getByTestId('multicamera-workspace').boundingBox();const timeline=await page.locator('.mc-timeline').boundingBox();expect(workspace!.height).toBeGreaterThan(500);expect(timeline!.y+timeline!.height).toBeLessThanOrEqual(960);
 await page.getByRole('button',{name:'Enlarge Camera 2',exact:true}).click();await expect(page.locator('.mc-tile')).toHaveCount(1);await expect(page.locator('.mc-tile')).toContainText('Camera 2');await page.getByRole('button',{name:'Return to camera grid',exact:true}).click();await expect(page.locator('.mc-tile')).toHaveCount(4);
 await page.getByRole('button',{name:'Cameras',exact:true}).click();await page.getByRole('dialog').getByRole('button',{name:'Camera 4',exact:true}).click();await page.keyboard.press('Escape');await expect(page.locator('.mc-tile')).toHaveCount(3);
 await page.getByRole('button',{name:'Back to project',exact:true}).click();await page.getByTestId('open-video-'+s.videos[0]).click();await expect(page.getByTestId('multicamera-workspace')).toHaveCount(0);await expect(page.getByTestId('canvas')).toHaveAttribute('data-frame','0');await expect(page.getByRole('button',{name:'Select Track 1',exact:true})).toBeVisible();expect((await state(request,s)).state).toEqual(before.state);
});

test('shared person assignment, focus, unlink, metadata undo, reload and session JSON validation/export',async({page,request})=>{
 const s=await setup(request);const before=await state(request,s);await open(page,s);await person(page,7);await assign(page,1,7);await page.getByTestId('camera-tile-'+s.cameras[1].id).getByRole('button',{name:'Camera 2',exact:true}).click();await expect(page.getByTestId('camera-tile-'+s.cameras[1].id)).toHaveClass(/is-active/);await assign(page,1,7);
 let saved=await session(request,s);expect(saved.people.map((p:any)=>p.person_id)).toEqual([7]);expect(saved.assignments).toHaveLength(2);expect(new Set(saved.assignments.map((a:any)=>a.person_uuid)).size).toBe(1);expect((await state(request,s)).state).toEqual(before.state);
 await page.getByRole('button',{name:'Focus person 7',exact:true}).click();await expect(page.getByRole('button',{name:'Show everyone',exact:true})).toBeVisible();await expect(page.locator('.mc-appearance-row')).toHaveCount(2);
 await page.getByRole('button',{name:'Draw person 7 here',exact:true}).click();expect(Object.keys((await state(request,s)).state.identities)).toHaveLength(2);
 await page.getByRole('button',{name:'Unlink track 1',exact:true}).click();await expect.poll(async()=>(await session(request,s)).assignments.length).toBe(1);await page.getByRole('button',{name:'Undo person or camera change',exact:true}).click();await expect.poll(async()=>(await session(request,s)).assignments.length).toBe(2);await page.getByRole('button',{name:'Redo person or camera change',exact:true}).click();await expect.poll(async()=>(await session(request,s)).assignments.length).toBe(1);await page.getByRole('button',{name:'Undo person or camera change',exact:true}).click();await expect.poll(async()=>(await session(request,s)).assignments.length).toBe(2);
 await page.reload();await page.getByTestId('open-project-'+s.pid).click();await page.getByTestId('open-session-'+s.session.id).click();await expect(page.getByTestId('canvas')).toHaveAttribute('data-frame','0');await expect(page.locator('.mc-person')).toContainText('Person 7');expect((await state(request,s)).state).toEqual(before.state);
 await page.getByRole('button',{name:'Export session',exact:true}).click();await expect(page.getByRole('heading',{name:'Validate & export camera session',exact:true})).toBeVisible();await expect(page.getByRole('button',{name:'Prepare camera session JSON',exact:true})).toBeDisabled();await page.getByRole('checkbox',{name:'I reviewed the cameras and shared person IDs',exact:true}).check();await page.getByRole('button',{name:'Validate camera session',exact:true}).click();await expect(page.getByTestId('multicam-validation-report')).toContainText('Validation passed. You can export.');await page.getByLabel('Camera session JSON filename',{exact:true}).fill('room-reviewed');await page.getByRole('button',{name:'Prepare camera session JSON',exact:true}).click();const link=page.getByRole('link',{name:'Download session JSON',exact:true});await expect(link).toBeVisible();await expect(link).toHaveAttribute('download','room-reviewed.json');const exported=await fail(await request.get((await link.getAttribute('href'))!));expect(exported.media_included).toBe(false);expect(exported.session.people).toHaveLength(1);expect(exported.session.assignments).toHaveLength(2);expect(exported.operations).toBeUndefined();
});

test('common playback uses exact frame timestamps, respects late starts and retains matching passive image and overlays',async({page,request})=>{
 const s=await setup(request,2,true,[0,.5]);await open(page,s);const late=page.getByTestId('camera-tile-'+s.cameras[1].id);await expect(late).toContainText('No recording');
 const target=s.ledgers[0].findIndex((f:any)=>f.seconds-s.ledgers[0][0].seconds>=.5);await page.getByLabel('Active camera frame',{exact:true}).fill(String(target));await expect(page.getByTestId('canvas')).toHaveAttribute('data-frame',String(target));await expect(late.locator('.mc-tile-header')).toContainText('Frame 0');await expect(late.locator('svg[aria-label="Annotations in Camera 2"]')).toBeVisible();
 let release!:()=>void;const gate=new Promise<void>(resolve=>{release=resolve;});let requested=false;const frameUrl=`**/api/videos/${s.videos[1]}/frames/1`;await page.route(frameUrl,async route=>{requested=true;await gate;await route.continue();});
 try{await page.getByRole('button',{name:'Next active camera frame',exact:true}).click();await expect.poll(()=>requested).toBe(true);await expect(late.locator('.mc-tile-header')).toContainText('Frame 1');await expect(late.locator('.mc-preview')).toHaveAttribute('data-displayed-frame','0');await expect(late.locator('svg[aria-label="Annotations in Camera 2"]')).toBeVisible();release();await expect(late.locator('.mc-preview')).toHaveAttribute('data-frame','1');await expect(late.locator('svg[aria-label="Annotations in Camera 2"]')).toBeVisible();}finally{release();await page.unroute(frameUrl);}
 await page.locator('.mc-local-track').first().locator('button').first().click();const beforeMissing=await state(request,s);await page.getByLabel('Shared camera timeline',{exact:true}).press('End');await expect(page.getByTestId('camera-tile-'+s.cameras[0].id)).toContainText('No recording');await expect(late.locator('.mc-tile-header')).toContainText('Frame 23');await page.locator('.mc-heading').click();await page.keyboard.press('Delete');await page.keyboard.press('c');expect((await state(request,s)).state).toEqual(beforeMissing.state);await page.getByLabel('Active camera frame',{exact:true}).fill('10');await expect(page.getByTestId('canvas')).toHaveAttribute('data-frame','10');
 await page.getByRole('button',{name:'Sync cameras',exact:true}).click();await page.getByLabel('Offset for Camera 2',{exact:true}).fill('0');await page.getByRole('button',{name:'Save synchronization',exact:true}).click();await expect(page.getByRole('dialog')).toHaveCount(0);expect((await session(request,s)).cameras[1].offset_seconds).toBe(0);
 await page.getByRole('button',{name:'Zoom in',exact:true}).click();const zoom=await page.getByTestId('canvas').getAttribute('data-scale');await page.getByTestId('canvas').press('h');const nextFrame=Number(await page.getByLabel('Active camera frame',{exact:true}).inputValue());await page.getByTestId('canvas').press('f');await expect(page.getByTestId('canvas')).toHaveAttribute('data-frame',String(nextFrame+1));await expect(late.locator('.mc-tile-header')).toContainText('Frame '+(nextFrame+1));await expect(page.getByTestId('canvas')).toHaveAttribute('data-scale',zoom!);await expect(page.getByTestId('canvas')).toHaveAttribute('data-tool','hand');
 await selectOption(page,'All camera playback speed','0.1×');await page.getByRole('button',{name:'Play all cameras',exact:true}).click();await expect(page.getByRole('button',{name:'Pause all cameras',exact:true})).toBeVisible();await page.getByRole('button',{name:'Pause all cameras',exact:true}).click();await expect(page.getByRole('button',{name:'Play all cameras',exact:true})).toBeVisible();
});

test('drawing and interpolating a shared person changes only the active recording',async({page,request})=>{
 const s=await setup(request,2,false);await open(page,s);await person(page);await page.getByRole('button',{name:'Draw person 1 here',exact:true}).click();await draw(page,[100,80],[200,300]);await page.getByLabel('Active camera frame',{exact:true}).fill('10');await expect(page.getByTestId('canvas')).toHaveAttribute('data-frame','10');await page.getByTestId('canvas').press('b');await draw(page,[140,80],[240,300]);await page.getByRole('button',{name:'Save',exact:true}).click();await expect(page.locator('.save-status')).toHaveText('Saved');const first=await state(request,s);expect(Object.values(first.state.observations).filter((o:any)=>o.video_id===s.videos[0])).toHaveLength(11);expect(Object.values(first.state.observations).filter((o:any)=>o.video_id===s.videos[1])).toHaveLength(0);
 await page.getByTestId('camera-tile-'+s.cameras[1].id).getByRole('button',{name:'Camera 2',exact:true}).click();await expect(page.getByTestId('canvas')).toHaveAttribute('data-frame','10');await page.getByRole('button',{name:'Draw person 1 here',exact:true}).click();await draw(page,[300,60],[420,280]);await page.getByRole('button',{name:'Save',exact:true}).click();await expect(page.locator('.save-status')).toHaveText('Saved');const after=await state(request,s);const camera1=(p:any)=>Object.fromEntries(Object.entries(p.state.observations).filter(([,o]:any)=>o.video_id===s.videos[0]));expect(camera1(after)).toEqual(camera1(first));expect(Object.values(after.state.observations).filter((o:any)=>o.video_id===s.videos[1])).toHaveLength(1);const saved=await session(request,s);expect(saved.assignments).toHaveLength(2);expect(new Set(saved.assignments.map((a:any)=>a.person_uuid)).size).toBe(1);expect(Object.values(after.state.identities).map((i:any)=>i.person_id)).toEqual([1,1]);
 const canvas=page.getByTestId('canvas');await canvas.press('Control+z');await page.getByRole('button',{name:'Save',exact:true}).click();const undone=await state(request,s);expect(camera1(undone)).toEqual(camera1(first));expect(Object.values(undone.state.observations).filter((o:any)=>o.video_id===s.videos[1])).toHaveLength(0);
});

test('a delayed new-track save cannot cancel a box gesture already in progress',async({page,request})=>{
 const s=await setup(request,2,false);await open(page,s);await person(page);
 let release!:()=>void,requested=false;const gate=new Promise<void>(resolve=>{release=resolve;});
 const operations=`**/api/projects/${s.pid}/operations`;
 await page.route(operations,async route=>{if(!requested&&route.request().method()==='POST'){requested=true;await gate;}await route.continue();});
 try{
  await page.getByRole('button',{name:'Draw person 1 here',exact:true}).click();await expect.poll(()=>requested).toBe(true);
  const canvas=page.getByTestId('canvas');const transform=await canvas.evaluate(element=>{const rect=element.getBoundingClientRect();return {x:rect.x+Number(element.getAttribute('data-offset-x')),y:rect.y+Number(element.getAttribute('data-offset-y')),scale:Number(element.getAttribute('data-scale'))};});
  // Start drawing before the identity save finishes, then complete the drag
  // after the shared-person assignment confirms the delayed save has settled.
  await page.mouse.move(transform.x+100*transform.scale,transform.y+80*transform.scale);await page.mouse.down();release();
  await expect.poll(async()=>(await session(request,s)).assignments.length).toBe(1);
  await page.mouse.move(transform.x+200*transform.scale,transform.y+300*transform.scale,{steps:6});await page.mouse.up();
  await page.getByRole('button',{name:'Save',exact:true}).click();await expect(page.locator('.save-status')).toHaveText('Saved');
  const saved=await state(request,s),rows=Object.values(saved.state.observations) as any[];
  expect(rows).toHaveLength(1);expect(rows[0]).toMatchObject({video_id:s.videos[0],frame_index:0});for(const [index,value] of [100,80,200,300].entries())expect(rows[0].boxes['class:Visible'][index]).toBeCloseTo(value,0);
  expect((await session(request,s)).assignments[0].identity_uuid).toBe(rows[0].identity_uuid);
 }finally{release();await page.mouse.up();await page.unroute(operations);}
});

test('session settings rename and remove camera membership without deleting video annotations',async({page,request})=>{
 const s=await setup(request,3);const before=await state(request,s);await open(page,s);await page.getByRole('button',{name:'Manage camera session',exact:true}).click();await page.getByLabel('Edit camera session name',{exact:true}).fill('Renamed room');await page.getByRole('button',{name:'Remove camera Camera 3',exact:true}).click();await expect(page.getByRole('alert')).toContainText('all its boxes stay in the project');await page.getByRole('button',{name:'Remove from session',exact:true}).click();await page.getByRole('button',{name:'Save session',exact:true}).click();await expect(page.getByRole('dialog')).toHaveCount(0);await expect(page.locator('.mc-heading')).toContainText('Renamed room');await expect(page.locator('.mc-tile')).toHaveCount(2);expect((await session(request,s)).cameras).toHaveLength(2);expect((await state(request,s)).state).toEqual(before.state);expect(Object.keys((await state(request,s)).videos)).toHaveLength(3);
 await page.getByRole('button',{name:'Manage camera session',exact:true}).click();await selectOption(page,'Existing video to add to session',new RegExp(s.videos[2].slice(0,6)));await page.getByRole('button',{name:'Add camera',exact:true}).click();await page.getByRole('button',{name:'Save session',exact:true}).click();await expect(page.getByRole('dialog')).toHaveCount(0);await expect(page.locator('.mc-tile')).toHaveCount(3);expect((await state(request,s)).state).toEqual(before.state);
});

test('explicit box selection follows the selected shared person and exposes camera assignment in the context menu',async({page,request})=>{
 const s=await setup(request,2);await open(page,s);
 await person(page,1);await assign(page,1,1);await person(page,2);await expect(page.getByRole('button',{name:'Draw person 2 here',exact:true})).toBeVisible();const canvas=page.getByTestId('canvas');const transform=await canvas.evaluate(e=>{const r=e.getBoundingClientRect();return {x:r.x+Number(e.getAttribute('data-offset-x')),y:r.y+Number(e.getAttribute('data-offset-y')),scale:Number(e.getAttribute('data-scale'))};});await page.mouse.click(transform.x+150*transform.scale,transform.y+200*transform.scale);await expect(page.getByRole('button',{name:'Draw person 1 here',exact:true})).toBeVisible();await canvas.press('f');await expect(canvas).toHaveAttribute('data-frame','1');const labels=JSON.parse((await canvas.getAttribute('data-labels'))!);expect(labels.some((label:any)=>label.identity===s.tracks[0])).toBe(true);
 await page.mouse.click(transform.x+150*transform.scale,transform.y+200*transform.scale,{button:'right'});await page.getByRole('menuitem',{name:'Assign to shared person…',exact:true}).click();await expect(page.getByRole('dialog',{name:'Assign track to a person',exact:true})).toBeVisible();await expect(page.getByRole('combobox',{name:'Shared person for track',exact:true})).toContainText('Person 1');
});

test('a session whose videos were removed can recover using remaining project recordings',async({page,request})=>{
 const s=await setup(request,4);const original=await session(request,s);await fail(await request.patch('/api/camera-sessions/'+original.id,{data:{revision:original.revision,name:original.name,cameras:original.cameras.slice(0,2),people:[],assignments:[]}}));for(const id of s.videos.slice(0,2))await fail(await request.delete('/api/videos/'+id+'?confirmed=true'));expect((await session(request,s)).cameras).toHaveLength(0);const before=await state(request,s);
 await page.goto('/');await page.getByTestId('open-project-'+s.pid).click();await page.getByTestId('open-session-'+s.session.id).click();await expect(page.getByText('No recordings in this session',{exact:true})).toBeVisible();await page.getByRole('button',{name:'Manage session',exact:true}).click();for(const id of s.videos.slice(2)){await selectOption(page,'Existing video to add to session',new RegExp(id.slice(0,6)));await page.getByRole('button',{name:'Add camera',exact:true}).click();}await page.getByRole('button',{name:'Save session',exact:true}).click();await expect(page.getByRole('dialog')).toHaveCount(0);await expect(page.locator('.mc-tile')).toHaveCount(2);await expect(page.getByTestId('canvas')).toHaveAttribute('data-frame','0');expect((await state(request,s)).state).toEqual(before.state);
});

test('metadata undo preserves an external editor’s changes instead of replacing their session snapshot',async({page,request})=>{
 const s=await setup(request);await open(page,s);await person(page,5);const saved=await session(request,s);await fail(await request.patch('/api/camera-sessions/'+saved.id,{data:{revision:saved.revision,name:'Renamed by another editor',cameras:saved.cameras,people:saved.people,assignments:saved.assignments}}));await page.getByRole('button',{name:'Undo person or camera change',exact:true}).click();await expect(page.getByRole('alert')).toContainText('Undo was stopped');const after=await session(request,s);expect(after.name).toBe('Renamed by another editor');expect(after.people.map((p:any)=>p.person_id)).toEqual([5]);await expect(page.locator('.mc-heading')).toContainText(after.name);
 await page.getByRole('button',{name:'Sync cameras',exact:true}).click();const current=await session(request,s);await fail(await request.patch('/api/camera-sessions/'+current.id,{data:{revision:current.revision,name:current.name,cameras:current.cameras.map((c:any,i:number)=>({...c,offset_seconds:i*.25})),people:current.people,assignments:current.assignments}}));await page.getByLabel('Offset for Camera 2',{exact:true}).fill('1');await page.getByRole('button',{name:'Save synchronization',exact:true}).click();await expect(page.getByRole('dialog').getByRole('alert')).toContainText('changed in another window');expect((await session(request,s)).cameras[1].offset_seconds).toBe(.25);await page.keyboard.press('Escape');await page.getByRole('button',{name:'Manage camera session',exact:true}).click();const settingsBase=await session(request,s);await fail(await request.patch('/api/camera-sessions/'+settingsBase.id,{data:{revision:settingsBase.revision,name:'Latest external name',cameras:settingsBase.cameras,people:settingsBase.people,assignments:settingsBase.assignments}}));await page.getByLabel('Edit camera session name',{exact:true}).fill('Stale local name');const settingsSave=page.getByRole('button',{name:'Save session',exact:true});if(await settingsSave.isEnabled())await settingsSave.click({force:true});await expect(page.getByRole('dialog').getByRole('alert').last()).toContainText(/changed (in another window|while these settings were open)/);expect((await session(request,s)).name).toBe('Latest external name');
});

test('Finish and navigation await repeated new-track requests and pending identity saves',async({page,request})=>{
 const s=await setup(request,2,false);await open(page,s);await person(page);let release!:()=>void;let requested=false;const gate=new Promise<void>(resolve=>{release=resolve});const operations=`**/api/projects/${s.pid}/operations`;await page.route(operations,async route=>{requested=true;await gate;await route.continue();});
 try{await page.getByTestId('canvas').press('n');await expect.poll(()=>requested).toBe(true);await page.getByTestId('canvas').press('n');await page.getByRole('button',{name:'Finish',exact:true}).click();await expect(page.getByTestId('multicamera-workspace')).toBeVisible();release();await expect(page.getByRole('heading',{name:'Validate & export camera session',exact:true})).toBeVisible();}finally{release();await page.unroute(operations);}
 expect(Object.keys((await state(request,s)).state.identities)).toHaveLength(1);expect((await session(request,s)).assignments).toHaveLength(1);await page.getByRole('button',{name:'Back to camera grid',exact:true}).click();await expect(page.getByRole('button',{name:'Unlink track 1',exact:true})).toBeVisible();let releasePatch!:()=>void;let patchRequested=false;const patchGate=new Promise<void>(resolve=>{releasePatch=resolve});const updates=`**/api/camera-sessions/${s.session.id}`;await page.route(updates,async route=>{if(route.request().method()==='PATCH'){patchRequested=true;await patchGate;}await route.continue();});
 try{await page.getByRole('button',{name:'Unlink track 1',exact:true}).click();await expect.poll(()=>patchRequested).toBe(true);await page.locator('.project-switch').click();await expect(page.getByTestId('multicamera-workspace')).toBeVisible();releasePatch();await expect(page.getByRole('heading',{name:/Multi-camera browser/})).toBeVisible();}finally{releasePatch();await page.unroute(updates);}expect((await session(request,s)).assignments).toHaveLength(0);
});

test('failed identity saves block Finish until explicitly retried and recording deletion never shows stale boxes',async({page,request})=>{
 const s=await setup(request,3);await open(page,s);await person(page);await assign(page);const updates=`**/api/camera-sessions/${s.session.id}`;await page.route(updates,route=>route.request().method()==='PATCH'?route.fulfill({status:503,json:{detail:'Temporary camera save outage'}}):route.continue());await page.getByRole('button',{name:'Unlink track 1',exact:true}).click();await expect(page.getByRole('button',{name:'Retry failed save',exact:true})).toBeVisible();await page.getByRole('button',{name:'Finish',exact:true}).click();await expect(page.getByTestId('multicamera-workspace')).toBeVisible();expect((await session(request,s)).assignments).toHaveLength(1);await page.unroute(updates);await page.getByRole('button',{name:'Retry failed save',exact:true}).click();await expect(page.getByRole('button',{name:'Retry failed save',exact:true})).toHaveCount(0);await expect.poll(async()=>(await session(request,s)).assignments.length).toBe(0);
 const pageErrors:string[]=[];page.on('pageerror',error=>pageErrors.push(error.message));await fail(await request.delete(`/api/videos/${s.videos[2]}?confirmed=true`));await expect(page.getByTestId('camera-tile-'+s.cameras[2].id)).toHaveCount(0);await expect(page.getByTestId('canvas')).toHaveAttribute('data-frame','0');expect(pageErrors).toEqual([]);expect((await session(request,s)).cameras).toHaveLength(2);
});

test('active source stepping preserves every frame when presentation timestamps repeat',async({page,request})=>{
 const s=await setup(request);const ledger=s.ledgers[0].map((frame:any,index:number)=>index===1?{...frame,seconds:s.ledgers[0][0].seconds}:frame);await page.route(`**/api/videos/${s.videos[0]}/ledger`,route=>route.fulfill({json:ledger}));await page.goto('/');await page.getByTestId('open-project-'+s.pid).click();await page.getByTestId('open-session-'+s.session.id).click();await expect(page.getByTestId('multicamera-workspace')).toBeVisible();await page.getByLabel('Active camera frame',{exact:true}).fill('0');await expect(page.getByTestId('canvas')).toHaveAttribute('data-frame','0');await page.getByTestId('canvas').press('f');await expect(page.getByTestId('canvas')).toHaveAttribute('data-frame','1');await page.getByTestId('canvas').press('d');await expect(page.getByTestId('canvas')).toHaveAttribute('data-frame','0');await page.getByTestId('canvas').press('f');await page.getByTestId('canvas').press('f');await expect(page.getByTestId('canvas')).toHaveAttribute('data-frame','2');
});

test('camera track eye hides complete boxes through navigation without changing annotations',async({page,request})=>{
 const s=await setup(request,2);await open(page,s);await person(page);await assign(page);const before=await state(request,s),links=await session(request,s);const canvas=page.getByTestId('canvas');await expect(canvas).toHaveAttribute('data-labels',new RegExp(s.tracks[0]));
 await page.getByRole('button',{name:'Hide track 1 boxes',exact:true}).click();await expect(page.getByTestId('camera-local-track-'+s.tracks[0])).toContainText('Boxes hidden');await expect(canvas).toHaveAttribute('data-labels','[]');await canvas.press('f');await expect(canvas).toHaveAttribute('data-frame','1');await expect(canvas).toHaveAttribute('data-labels','[]');
 await page.getByTestId('camera-tile-'+s.cameras[1].id).getByRole('button',{name:'Camera 2',exact:true}).click();const passive=page.getByTestId('camera-tile-'+s.cameras[0].id);await expect(passive.getByRole('img',{name:'Camera 1, frame 1',exact:true})).toBeVisible();await expect(passive.locator('.mc-preview-box')).toHaveCount(0);
 await passive.getByRole('button',{name:'Camera 1',exact:true}).click();await expect(page.getByRole('button',{name:'Show track 1 boxes',exact:true})).toBeVisible();await expect(canvas).toHaveAttribute('data-labels','[]');await page.getByRole('button',{name:'Show all boxes in this camera',exact:true}).click();await expect(canvas).toHaveAttribute('data-labels',new RegExp(s.tracks[0]));await page.getByRole('button',{name:'Hide track 1 boxes',exact:true}).click();await page.reload();await page.getByTestId('open-project-'+s.pid).click();await page.getByTestId('open-session-'+s.session.id).click();await expect(page.getByRole('button',{name:'Show track 1 boxes',exact:true})).toBeVisible();await expect(canvas).toHaveAttribute('data-frame','0');await expect(canvas).toHaveAttribute('data-labels','[]');expect((await state(request,s)).state).toEqual(before.state);expect((await session(request,s)).assignments).toEqual(links.assignments);
});

test('deleting a camera track confirms its scope and Undo restores boxes and shared-person links',async({page,request})=>{
 const s=await setup(request,3);await open(page,s);await person(page);await assign(page);await page.getByTestId('camera-tile-'+s.cameras[1].id).getByRole('button',{name:'Camera 2',exact:true}).click();await assign(page);await page.getByTestId('camera-tile-'+s.cameras[0].id).getByRole('button',{name:'Camera 1',exact:true}).click();const before=await state(request,s);const linked=await session(request,s);
 await page.getByRole('button',{name:'Delete track 1 from Camera 1',exact:true}).click();await expect(page.getByRole('dialog')).toContainText('shared person and their tracks in other cameras stay intact');await page.getByRole('button',{name:'Keep track',exact:true}).click();expect((await state(request,s)).state).toEqual(before.state);
 await page.getByRole('button',{name:'Delete track 1 from Camera 1',exact:true}).click();await page.getByRole('button',{name:'Delete camera track',exact:true}).click();await expect(page.getByTestId('camera-local-track-'+s.tracks[0])).toHaveCount(0);await expect.poll(async()=>(await state(request,s)).state.identities[s.tracks[0]]).toBeUndefined();await expect.poll(async()=>(await session(request,s)).assignments.length).toBe(1);const after=await state(request,s);const otherCameraRows=(data:any)=>Object.fromEntries(Object.entries(data.state.observations).filter(([,row]:any)=>row.video_id!==s.videos[0]));expect(otherCameraRows(after)).toEqual(otherCameraRows(before));expect((await session(request,s)).people).toEqual(linked.people);
 await page.getByRole('button',{name:'Undo delete',exact:true}).click();await expect(page.getByTestId('camera-local-track-'+s.tracks[0])).toBeVisible();await expect.poll(async()=>(await state(request,s)).state).toEqual(before.state);await expect.poll(async()=>(await session(request,s)).assignments.length).toBe(2);const restored=await session(request,s);expect(restored.assignments).toEqual(expect.arrayContaining(linked.assignments));
});

test('pending annotation saves allow frame navigation and shared-person creation without stale saving errors',async({page,request})=>{
 const s=await setup(request,3);await open(page,s);await page.getByRole('button',{name:'Select local track 1',exact:true}).click();
 let release!:()=>void,requested=false;const gate=new Promise<void>(resolve=>{release=resolve});let held=false;
 await page.route(`**/api/projects/${s.pid}/operations`,async route=>{if(!held){held=true;requested=true;await gate;}await route.continue();});
 try{
  const canvas=page.getByTestId('canvas');await canvas.press('b');await draw(page,[105,85],[205,305]);await expect.poll(()=>requested).toBe(true);
  await expect(page.locator('.mc-save-status')).toHaveText('Saving…');
  for(let frame=1;frame<=3;frame++){await canvas.press('f');await expect(canvas).toHaveAttribute('data-frame',String(frame));}
  // This metadata change has no dependency on the unsent geometry operation.
  await person(page,17);expect((await session(request,s)).people.map((p:any)=>p.person_id)).toContain(17);
  await expect(canvas).toHaveAttribute('data-frame','3');await expect(page.locator('.mc-save-status')).toHaveText('Saving…');await expect(page.getByRole('alert')).toHaveCount(0);
  release();await expect(page.locator('.save-status')).toHaveText('Saved');await expect(page.locator('.mc-save-status')).toHaveText('Saved');
  await expect(canvas).toHaveAttribute('data-frame','3');await expect(page.getByRole('alert')).toHaveCount(0);
  const saved=await state(request,s);const row:any=Object.values(saved.state.observations).find((o:any)=>o.video_id===s.videos[0]&&o.frame_index===0&&o.identity_uuid===s.tracks[0]);for(const [i,value] of [105,85,205,305].entries())expect(row.boxes['class:Visible'][i]).toBeCloseTo(value,3);
  await page.reload();await page.getByTestId('open-project-'+s.pid).click();await page.getByTestId('open-session-'+s.session.id).click();await expect(page.getByTestId('canvas')).toHaveAttribute('data-frame','0');expect((await state(request,s)).state.observations[row.id]).toEqual(row);
 }finally{release()}
});

test('attributes on one camera track leave the second camera independent',async({page,request})=>{
 const s=await setup(request);
 const project=await state(request,s);
 await fail(await request.patch('/api/projects/'+s.pid+'/settings',{data:{
   name:project.name,base_revision:project.revision,object_types:[{id:'person',name:'Visitor',fields:[
     {id:'cap',name:'Wearing cap',kind:'boolean',scope:'track',required:false,options:[]}
   ]}]
 }}));
 await open(page,s);
 await page.getByRole('button',{name:'Select local track 1'}).click();
 await page.getByRole('button',{name:'Attributes',exact:true}).click();
 await selectOption(page,'Object type','Visitor');
 await page.getByRole('button',{name:'Yes',exact:true}).click();
 await expect.poll(async()=>(await state(request,s)).state.identities[s.tracks[0]].attributes).toEqual({cap:{answer:{value:'yes'}}});
 expect((await state(request,s)).state.identities[s.tracks[1]].attributes).toBeUndefined();
});

test('split and merge in a camera keep the original shared link and protect against merging it away',async({page,request})=>{
 const s=await setup(request,2,false);
 await open(page,s);await person(page);
 await page.getByRole('button',{name:'Draw person 1 here',exact:true}).click();
 await draw(page,[100,80],[200,300]);
 const canvas=page.getByTestId('canvas'),dialog=page.getByRole('dialog');
 const go=async(frame:number)=>{
  await page.getByLabel('Active camera frame',{exact:true}).fill(String(frame));
  await expect(canvas).toHaveAttribute('data-frame',String(frame));
 };
 await go(10);await draw(page,[140,80],[240,300]);
 const saved=async()=>expect(page.locator('.save-status')).toHaveText('Saved');
 await saved();
 const original=(await session(request,s)).assignments;
 expect(original).toHaveLength(1);
 const menu=async(name:string)=>{
  const position=await canvas.evaluate(e=>({x:Number(e.getAttribute('data-offset-x'))+170*Number(e.getAttribute('data-scale')),y:Number(e.getAttribute('data-offset-y'))+180*Number(e.getAttribute('data-scale'))}));
  await canvas.click({position,button:'right'});
  await page.getByRole('menuitem',{name}).click();
 };
 await go(5);await menu('Split track');
 await dialog.getByRole('button',{name:'Split track'}).click();await saved();
 expect((await session(request,s)).assignments).toEqual(original);
 expect(Object.keys((await state(request,s)).state.identities)).toHaveLength(2);
 await menu('Merge tracks');
 await expect(dialog.getByRole('alert')).toContainText('shared person');
 await dialog.getByRole('button',{name:'Cancel'}).click();
 await go(0);await menu('Merge tracks');
 await dialog.getByRole('button',{name:'Merge tracks'}).click();await saved();
 expect((await session(request,s)).assignments).toEqual(original);
 expect(Object.keys((await state(request,s)).state.identities)).toEqual([original[0].identity_uuid]);
});
