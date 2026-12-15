import {test,expect} from '../../frontend/node_modules/@playwright/test';
import {execFileSync} from 'node:child_process';
import path from 'node:path';

test('50,001-box import survives a lost save acknowledgement, reload and one-step Undo/Redo with exact assignments',async({page,request})=>{
 test.setTimeout(180000);
 const relative='.frameinsight/qa/issue17/browser-5001.mp4';
 execFileSync(process.env.FRAMEINSIGHT_TEST_PYTHON||'python3',[path.resolve('../tests/fixtures/make_large_import_video.py'),path.resolve('..',relative)]);
 const data=async(r:any)=>{if(!r.ok())throw new Error((await r.text()).slice(0,500));return r.json()};
 const project=await data(await request.post('/api/projects',{data:{name:'Large import '+Date.now(),classes:['A','B']}}));
 const added=await data(await request.post(`/api/projects/${project.id}/videos/local`,{data:{path:relative}}));
 await expect.poll(async()=>(await data(await request.get('/api/projects/'+project.id,{maxRetries:2}))).videos[added.video_id].status,{timeout:60000}).toBe('ready');
 const before=await data(await request.get('/api/projects/'+project.id,{maxRetries:2})),video=before.videos[added.video_id];expect(video.frame_count).toBe(5001);
 const state:any={identities:{},segments:{},observations:{},intervals:{},links:{},reviews:{},proposal_reviews:{}};
 for(let id=1;id<=10;id++){
  const name=id%2?'A':'B',key='class:'+name;state.identities['p'+id]={id:'p'+id,person_id:id,box_styles:{[key]:{class_name:name,color:id%2?'#38bdf8':'#a3e635'}}};
  state.segments['s'+id]={id:'s'+id,video_id:'source',identity_uuid:'p'+id,start:0,end:5000};
 }
 for(let index=0;index<50001;index++){
  const id=index%10+1,frame=Math.floor(index/10),name=id%2?'A':'B';
  state.observations[String(index)]={id:String(index),video_id:'source',identity_uuid:'p'+id,segment_id:'s'+id,frame_index:frame,full_quality:'unknown',boxes:{['class:'+name]:[id*10,10,id*10+8,60]}};
 }
 const source={format:'frameinsight.annotations',schema_version:3,videos:{source:{...video,id:'source'}},state};
 await page.route('**/api/updates/check*',r=>r.fulfill({json:{status:'current',can_install:false}}));
 await page.goto('/');await page.getByTestId('open-project-'+project.id).click();await page.getByTestId('open-video-'+added.video_id).click();
 await page.getByRole('button',{name:'Import annotations',exact:true}).click();
 await page.getByLabel('Annotation file',{exact:true}).setInputFiles({name:'large-native.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(source))});
 await page.getByRole('button',{name:'Preview import',exact:true}).click();await expect(page.getByRole('region',{name:'Import preview'})).toContainText('50001 boxes',{timeout:60000});
 let posts=0;await page.route(`**/api/projects/${project.id}/operations/annotation-import`,async route=>{
  posts++;const response=await route.fetch({timeout:60000});if(posts===1)await route.fulfill({status:503,json:{detail:'Simulated lost acknowledgement'}});else await route.fulfill({response});
 });
 await page.getByRole('button',{name:'Add annotations',exact:true}).click();await expect(page.getByRole('alert')).toContainText('Retry saving',{timeout:60000});
 const saved=await data(await request.get('/api/projects/'+project.id,{maxRetries:2}));expect(saved.revision).toBe(1);expect(Object.keys(saved.state.observations)).toHaveLength(50001);
 await page.getByRole('button',{name:'Retry saving import',exact:true}).click();await expect(page.getByRole('dialog')).toHaveCount(0,{timeout:60000});expect(posts).toBe(2);
 await page.reload();await page.getByTestId('open-project-'+project.id).click();await page.getByTestId('open-video-'+added.video_id).click();await expect(page.getByTestId('canvas')).toHaveAttribute('data-frame','0');
 const restored=await data(await request.get('/api/projects/'+project.id,{maxRetries:2}));expect(restored.revision).toBe(1);expect(Object.keys(restored.state.identities)).toHaveLength(10);
 const identities=restored.state.identities;const observations=Object.values(restored.state.observations) as any[];
 const frames=Array(5001).fill(0),trackCounts:Record<number,number>={};let invalid=0;
 for(const row of observations){const id=identities[row.identity_uuid].person_id;trackCounts[id]=(trackCounts[id]||0)+1;if(row.frame_index<0||row.frame_index>5000){invalid++;continue;}frames[row.frame_index]++;const keys=Object.keys(row.boxes);if(keys.length!==1||keys[0]!==('class:'+(id%2?'A':'B'))||JSON.stringify(row.boxes[keys[0]])!==JSON.stringify([id*10,10,id*10+8,60]))invalid++;}
 expect(invalid).toBe(0);expect(frames.slice(0,5000).every(count=>count===10)).toBe(true);expect(frames[5000]).toBe(1);expect(trackCounts).toEqual({1:5001,2:5000,3:5000,4:5000,5:5000,6:5000,7:5000,8:5000,9:5000,10:5000});
 expect(observations.filter(o=>o.frame_index===5000)).toHaveLength(1);expect(identities[observations.find(o=>o.frame_index===5000).identity_uuid].person_id).toBe(1);
 const revision=async()=>(await data(await request.get('/api/projects',{maxRetries:2}))).find((row:any)=>row.id===project.id).revision;
 await page.keyboard.press('Control+z');await expect.poll(revision,{timeout:60000,intervals:[500,1000]}).toBe(2);expect(Object.keys((await data(await request.get('/api/projects/'+project.id,{maxRetries:2}))).state.observations)).toHaveLength(0);
 await page.keyboard.press('Control+Shift+z');await expect.poll(revision,{timeout:60000,intervals:[500,1000]}).toBe(3);
 const final=await data(await request.get('/api/projects/'+project.id,{maxRetries:2}));expect(final.state).toEqual(saved.state);
});
