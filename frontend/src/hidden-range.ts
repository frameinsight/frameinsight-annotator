import {type Domain,type Segment,uuid,getBox,setBox,boxKeys,identityGeometryKeys} from './types';
import {isInterpolated,markCorrected} from './interpolation';

// Called inside one store commit: deletion, segment repair and the gap share Undo.
export function markHiddenRange(d:Domain,videoId:string,identityId:string,start:number,end:number,frameCount:number){
 if(!d.identities[identityId])throw new Error('Select a person first.');
 if(!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||start<0||end<start||end>=frameCount)throw new Error(`Enter a valid range from 0 to ${frameCount-1}; the last frame must be at or after the first.`);
 const belongs=(row:{video_id:string;identity_uuid:string})=>row.video_id===videoId&&row.identity_uuid===identityId;
 let removed=0;
 for(const o of Object.values(d.observations))if(belongs(o)&&o.frame_index>=start&&o.frame_index<=end){if(boxKeys(o).length)removed++;delete d.observations[o.id];}

 // Keep the original reason/evidence on portions of older gaps outside the range.
 for(const gap of Object.values(d.intervals)){
  if(!belongs(gap)||gap.start>end||(gap.end!==null&&gap.end<start))continue;
  const original={...gap};delete d.intervals[gap.id];
  if(original.start<start)d.intervals[original.id]={...original,end:start-1};
  if(end+1<frameCount&&(original.end===null||original.end>end)){const id=original.start<start?uuid():original.id;d.intervals[id]={...original,id,start:end+1};}
 }

 const boundaries:Segment[]=[];
 for(const segment of Object.values(d.segments)){
  if(!belongs(segment)||segment.start>end||(segment.end!==null&&segment.end<start))continue;
  const original={...segment},left=original.start<start,right=end+1<frameCount&&(original.end===null||original.end>end);
  delete d.segments[segment.id];
  if(left){const part={...original,end:start-1};d.segments[part.id]=part;boundaries.push(part);}
  if(right){
   const id=left?uuid():original.id,part={...original,id,start:end+1};d.segments[id]=part;boundaries.push(part);
   for(const o of Object.values(d.observations))if(o.segment_id===original.id&&o.frame_index>end&&o.segment_id!==id){o.segment_id=id;o.review_state='draft';}
  }
 }
 // Retained edge boxes become draft keyframes, so edits can still interpolate
 // within either surviving side without drawing across the hidden interval.
 for(const segment of boundaries){
  const rows=Object.values(d.observations).filter(o=>o.segment_id===segment.id).sort((a,b)=>a.frame_index-b.frame_index);
  const edge=segment.end===start-1?rows.at(-1):rows[0];
  if(edge&&isInterpolated(edge)){markCorrected(edge);edge.review_state='draft';edge.evidence_note+='\nRetained as a keyframe at a user-marked hidden-range boundary; verify against the image.';}
 }
 const id=uuid();d.intervals[id]={id,video_id:videoId,identity_uuid:identityId,start,end,reason:'unknown',evidence_note:'Boxes deleted by the annotator. Automatically not visible; the physical cause is unspecified.'};
 for(const review of Object.values(d.reviews))if(review.video_id===videoId&&review.frame_index>=start&&review.frame_index<=end){review.complete=false;review.checked_all_people=false;}
 return removed;
}

// Drawing is also the way to correct an absence: no separate resume action.
export function prepareVisibleFrame(d:Domain,videoId:string,identityId:string,frame:number){
 const belongs=(row:{video_id:string;identity_uuid:string})=>row.video_id===videoId&&row.identity_uuid===identityId;
 for(const gap of Object.values(d.intervals)){
  if(!belongs(gap)||gap.start>frame||(gap.end!==null&&gap.end<frame))continue;
  const old={...gap};delete d.intervals[gap.id];
  if(old.start<frame)d.intervals[old.id]={...old,end:frame-1};
  if(old.end!==null&&old.end>frame){const id=old.start<frame?uuid():old.id;d.intervals[id]={...old,id,start:frame+1};}
 }
 const segments=Object.values(d.segments).filter(belongs);
 const containing=segments.find(s=>s.start<=frame&&(s.end===null||s.end>=frame));if(containing)return containing;
 const gaps=Object.values(d.intervals).filter(belongs);
 const clear=(start:number,end:number)=>!gaps.some(g=>g.start<=end&&(g.end===null||g.end>=start));
 const next=segments.filter(s=>s.start>frame).sort((a,b)=>a.start-b.start)[0];
 if(next&&clear(frame,next.start)){next.start=frame;return next;}
 const previous=segments.filter(s=>s.end!==null&&s.end<frame).sort((a,b)=>b.end!-a.end!)[0];
 if(previous&&clear(previous.end!,frame)){previous.end=frame;return previous;}
 const following=[...gaps.map(g=>g.start),...segments.map(s=>s.start)].filter(start=>start>frame);
 const id=uuid(),segment:Segment={id,video_id:videoId,identity_uuid:identityId,start:frame,end:following.length?Math.min(...following)-1:null,status:'verified'};
 d.segments[id]=segment;return segment;
}

export function scopeGeometryGaps(d:Domain,videoId:string,identityId:string,geometry:import('./types').Geometry){
 // Split legacy all-box gaps into scopes before restoring just the drawn type.
 for(const gap of Object.values(d.intervals))if(gap.video_id===videoId&&gap.identity_uuid===identityId&&!gap.geometry){
  const known=identityGeometryKeys(d,identityId),keys=[...new Set([...(known.some(k=>k==='person_ext'||k==='person_visible')?['person_visible','person_ext']:[]),...known,geometry])];gap.geometry=keys[0];for(const key of keys.slice(1)){const id=uuid();d.intervals[id]={...gap,id,geometry:key};}
 }
}

// Scoped gaps leave the other box type and shared track segments intact.
export function deleteGeometryRange(d:Domain,videoId:string,identityId:string,start:number,end:number,frameCount:number,geometry:import('./types').Geometry){
 if(!d.identities[identityId])throw new Error('Select a person first.');
 if(!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||start<0||end<start||end>=frameCount)throw new Error(`Enter a valid range from 0 to ${frameCount-1}.`);
 scopeGeometryGaps(d,videoId,identityId,geometry);
 // The most recent deletion replaces older barriers only in this class/range.
 for(const gap of Object.values(d.intervals)){
  if(gap.video_id!==videoId||gap.identity_uuid!==identityId||gap.geometry!==geometry||gap.start>end||(gap.end!==null&&gap.end<start))continue;
  const old={...gap};delete d.intervals[gap.id];
  if(old.start<start)d.intervals[old.id]={...old,end:start-1};
  if(old.end===null||old.end>end){const id=old.start<start?uuid():old.id;d.intervals[id]={...old,id,start:end+1};}
 }
 const rows=Object.values(d.observations).filter(o=>o.video_id===videoId&&o.identity_uuid===identityId).sort((a,b)=>a.frame_index-b.frame_index);
 let removed=0;
 for(const o of rows)if(o.frame_index>=start&&o.frame_index<=end){
  if(getBox(o,geometry))removed++;
  setBox(o,geometry,null);delete o.provenance[geometry];o.geometry_link='independent';o.review_state='draft';
  if(geometry==='person_ext')o.full_quality='unknown';
  if(!boxKeys(o).length)delete d.observations[o.id];
 }
 // Retain boundary coordinates as anchors only for the affected geometry.
 for(const edge of [rows.filter(o=>o.frame_index<start&&getBox(o,geometry)).at(-1),rows.find(o=>o.frame_index>end&&getBox(o,geometry))])if(edge){markCorrected(edge,geometry);edge.review_state='draft';}
 const id=uuid();d.intervals[id]={id,video_id:videoId,identity_uuid:identityId,start,end,geometry,repair_id:id,reason:'unknown',evidence_note:'Boxes deleted by the annotator; cause unspecified.'};
 for(const r of Object.values(d.reviews))if(r.video_id===videoId&&r.frame_index>=start&&r.frame_index<=end){r.complete=false;r.checked_all_people=false;}
 return removed;
}

export function prepareGeometryFrame(d:Domain,videoId:string,identityId:string,frame:number,geometry:import('./types').Geometry){
 // Preserve the deletion identity when its interval is split by replacement boxes.
 for(const gap of Object.values(d.intervals))if(gap.video_id===videoId&&gap.identity_uuid===identityId&&(!gap.geometry||gap.geometry===geometry)&&gap.start<=frame&&(gap.end===null||gap.end>=frame))gap.repair_id??=gap.id;
 scopeGeometryGaps(d,videoId,identityId,geometry);
 for(const gap of Object.values(d.intervals)){
  if(gap.video_id!==videoId||gap.identity_uuid!==identityId||gap.geometry!==geometry||gap.start>frame||(gap.end!==null&&gap.end<frame))continue;
  const old={...gap};delete d.intervals[gap.id];
  if(old.start<frame)d.intervals[old.id]={...old,end:frame-1};
  if(old.end!==null&&old.end>frame){const id=old.start<frame?uuid():old.id;d.intervals[id]={...old,id,start:frame+1};}
 }
 // Segments group identities; geometry-specific gaps supply interpolation barriers.
 const segments=Object.values(d.segments).filter(s=>s.video_id===videoId&&s.identity_uuid===identityId);
 const containing=segments.find(s=>s.start<=frame&&(s.end===null||s.end>=frame));if(containing)return containing;
 const next=segments.filter(s=>s.start>frame).sort((a,b)=>a.start-b.start)[0];
 if(next){next.start=frame;return next;}
 const previous=segments.sort((a,b)=>b.start-a.start)[0];if(previous){previous.end=frame;return previous;}
 const id=uuid(),segment:Segment={id,video_id:videoId,identity_uuid:identityId,start:frame,end:null,status:'verified'};d.segments[id]=segment;return segment;
}

// The return frame has already been reopened by prepareGeometryFrame. The
// caller passes the first empty frame after the last box of this class.
// Preserve existing reasons and notes. A fresh repair ID keeps edits at the
// two endpoints from reopening a previously deleted section automatically.
export function protectReturnGap(d:Domain,videoId:string,identityId:string,geometry:import('./types').Geometry,start:number,end:number){
 if(start>end)return;
 const repair_id=uuid();
 const gaps=Object.values(d.intervals).filter(g=>g.video_id===videoId&&g.identity_uuid===identityId&&g.geometry===geometry&&g.start<=end&&(g.end??Infinity)>=start).sort((a,b)=>a.start-b.start);
 function cover(first:number,last:number){
  if(first>last)return;
  const id=uuid();
  d.intervals[id]={id,video_id:videoId,identity_uuid:identityId,geometry,start:first,end:last,repair_id,reason:'unknown',evidence_note:'Interpolation skipped when the track returned.'};
 }
 let next=start;
 for(const gap of gaps){
  cover(next,gap.start-1);
  gap.repair_id=repair_id;
  next=Math.max(next,(gap.end??end)+1);
 }
 cover(next,end);
}
