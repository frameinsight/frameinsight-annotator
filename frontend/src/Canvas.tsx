import {FrameStatus} from './FrameStatus';
import {annotationColor} from './display-colors';
import {defaultCanvasPreferences,type CanvasPreferences} from './canvas-preferences';
import {CopyToClassIcon,CopyPreviousBoxIcon,DeleteRangeIcon,RestoreRangeIcon} from './components/AnnotationIcons';
import {CanvasLabels,measureLabelText} from './CanvasLabels';
import {LABEL_HEIGHT,layoutLabels,hitLabel,type CanvasBadge} from './canvas-labels';
import {forwardRef,useEffect,useImperativeHandle,useLayoutEffect,useRef,useState,type ReactNode} from 'react';
import {Stage,Layer,Image as KImage,Rect,Text,Group} from 'react-konva';
import {ContextMenu} from 'radix-ui';
import {Merge,Scissors,MousePointer2,SquareDashed,Hand,Plus,Maximize,Undo2,Redo2,EyeOff,Focus,Trash2,Tags,Settings2,ChevronRight,Check,WandSparkles} from 'lucide-react';
import {hitCanvasBox} from './canvas-hit';
import {hasOpenOverlay} from './shortcut-guards';
import {frameImageCache} from './frame-image-cache';
import {Button} from './components/ui/button';
import './canvas-controls.css';
import {useStore} from './store';
import {useShallow} from 'zustand/react/shallow';
import {VISIBLE_ONLY,boxStyle,geometryLabel,getBox,boxKeys} from './types';
import {type Box,type Geometry,type Proposal,geometries,currentObservation,frameObservations} from './types';
import {type View,toSource,normalized,edgeHit,contains,resizeBox,moveBox,clamp} from './geometry';
export type CanvasTool='select'|'draw'|'hand';
export type CanvasControlsState={tool:CanvasTool;scale:number;ready:boolean};
export type CanvasHandle={toggleSkip:()=>void;tool:(tool:CanvasTool)=>void;finish:()=>void;cancel:()=>void;fit:()=>void;zoom:(factor:number)=>void;space:(down:boolean)=>boolean;isReady:()=>boolean};
type Gesture={kind:'draw'|'move'|'resize'|'pan'|'click';start:[number,number];screen:[number,number];box:Box|null;original:Box|null;edge:string;videoId:string;frame:number;activeId:string;geometry:Geometry;moved:boolean;alt:boolean;view:View};

function resizeHandles([x1,y1,x2,y2]:Box){return [
 {x:x1,y:y1,edge:'nw'},{x:x2,y:y1,edge:'ne'},{x:x1,y:y2,edge:'sw'},{x:x2,y:y2,edge:'se'},
 {x:(x1+x2)/2,y:y1,edge:'n'},{x:(x1+x2)/2,y:y2,edge:'s'},{x:x1,y:(y1+y2)/2,edge:'w'},{x:x2,y:(y1+y2)/2,edge:'e'},
]}
const resizeCursor=(edge:string)=>edge.length===2?(edge==='nw'||edge==='se'?'nwse-resize':'nesw-resize'):(edge==='n'||edge==='s'?'ns-resize':'ew-resize');

export const EditorCanvas=forwardRef<CanvasHandle,{proposals:Proposal[];showProposals:boolean;hiddenClasses:Record<string,boolean>;dimOutside:boolean;preferences?:CanvasPreferences;colorMode?:'class'|'track';expectedContext?:{videoId:string;frame:number};displayLabels?:Record<string,{label:string;color:string}>;focusedIdentityIds?:string[]|null;onNewTrack?:()=>void;onSelectTrack?:(id:string)=>void;onAssignPerson?:()=>void;onColorModeChange?:(mode:'class'|'track')=>void;onAction?:(action:string)=>void;onControlsChange?:(state:CanvasControlsState)=>void}>(({proposals,showProposals,hiddenClasses,dimOutside,preferences=defaultCanvasPreferences,colorMode='class',expectedContext,displayLabels={},focusedIdentityIds=null,onNewTrack,onSelectTrack,onAssignPerson,onColorModeChange,onAction,onControlsChange},ref)=>{
 const {project,videoId,frame,activeId,geometry,hiddenIds}=useStore(useShallow(state=>({project:state.project,videoId:state.videoId,frame:state.frame,activeId:state.activeId,geometry:state.geometry,hiddenIds:state.hiddenIds})));const video=project?.videos[videoId];
 const displayColor=(person:import('./types').Identity|undefined,g:Geometry)=>colorMode==='track'&&person&&displayLabels[person.id]?displayLabels[person.id].color:annotationColor(project,person,g,colorMode);
 const menuDialog=useRef(false),menuOpen=useRef(false);
 const [tool,setTool]=useState<CanvasTool>('select'),[menuTarget,setMenuTarget]=useState<{identity:string;geometry:Geometry}|null>(null);
 const [skipNext,setSkipNext]=useState(false);
 useLayoutEffect(()=>setSkipNext(false),[project?.id,videoId,activeId,geometry]);
 function toggleSkip(){
  if(!activeId||hiddenIds[activeId])return useStore.getState().toast('Select a track first.');
  if(!skipNext&&tool==='hand')chooseTool('select');
  setSkipNext(value=>!value);
 }
 const [menuHits,setMenuHits]=useState<{identity:string;geometry:Geometry}[]>([]);
 const host=useRef<HTMLDivElement>(null),gesture=useRef<Gesture|null>(null),spaceDown=useRef(false),panned=useRef(false),cycle=useRef(0);
 const [size,setSize]=useState({w:800,h:600}),[view,setView]=useState<View>({x:0,y:0,scale:1}),[image,setImage]=useState<{key:string;image:HTMLImageElement}|null>(null),[frameError,setFrameError]=useState<{key:string;message:string}|null>(null),[retryFrame,setRetryFrame]=useState(0),[preview,setPreview]=useState<Box|null>(null),[cursor,setCursor]=useState('crosshair');

 const lastComplete=useRef<{videoId:string;frame:number;scene:ReactNode;badges:CanvasBadge[];width:number;height:number}|null>(null);
 const requestedKey=videoId+':'+frame;const displayedImage=frameImageCache.peek(requestedKey)||(image?.key===requestedKey?image.image:undefined);const ready=!!displayedImage&&!!video&&(!expectedContext||expectedContext.videoId===videoId&&expectedContext.frame===frame);
 // Read the store as well as this render: navigation updates synchronously,
 // before React commits the next frame. No action may edit a retained preview.
 const editable=()=>{const current=useStore.getState();return ready&&current.videoId===videoId&&current.frame===frame;};
 const error=frameError?.key===requestedKey?frameError.message:'';
 const controlsCallback=useRef(onControlsChange);controlsCallback.current=onControlsChange;
 useEffect(()=>{controlsCallback.current?.({tool,scale:view.scale,ready});},[tool,view.scale,ready]);
 useLayoutEffect(()=>{const ro=new ResizeObserver(entries=>{const r=entries[0].contentRect;setSize({w:r.width,h:r.height})});if(host.current)ro.observe(host.current);return()=>ro.disconnect()},[]);
 const autoFit=useRef(true),fittedVideo=useRef('');
 const fit=()=>{autoFit.current=true;fitView()};
 const fitView=()=>{if(!video?.width)return;const scale=Math.min(Math.max(1,size.w-48)/video.width,Math.max(1,size.h-48)/video.height);setView({scale,x:(size.w-video.width*scale)/2,y:(size.h-video.height*scale)/2})};
 useLayoutEffect(()=>{
  if(fittedVideo.current!==videoId){fittedVideo.current=videoId;autoFit.current=true;}
  if(autoFit.current&&!gesture.current)fitView();
 },[videoId,video?.width,size.w,size.h]);
 useEffect(()=>{let cancelled=false;setFrameError(null);if(!videoId||!video?.frame_count)return;const key=requestedKey;
 frameImageCache.load(key,`/api/videos/${videoId}/frames/${frame}`).then(img=>{if(cancelled)return;setImage({key,image:img});for(const delta of [1,-1]){const f=frame+delta;if(f>=0&&f<video.frame_count)void frameImageCache.load(videoId+':'+f,`/api/videos/${videoId}/frames/${f}`).catch(()=>{});}}).catch(e=>{if(!cancelled)setFrameError({key,message:e instanceof Error?e.message:String(e)})});return()=>{cancelled=true};},[requestedKey,video?.frame_count,retryFrame]);
 const preparing=useRef(false);
 useEffect(()=>{
  const finished=preparing.current&&video?.status==='ready';preparing.current=video?.status==='indexing';
  if(!error||(!preparing.current&&!finished))return;
  const timer=window.setTimeout(()=>setRetryFrame(value=>value+1),finished?0:1000);
  return()=>window.clearTimeout(timer);
 },[error,video?.status,requestedKey]);
 const observations=frameObservations(project,videoId,frame).filter(o=>!hiddenIds[o.identity_uuid]&&(focusedIdentityIds===null||focusedIdentityIds.includes(o.identity_uuid)));
 const active=currentObservation(project,videoId,frame,activeId);
 const className=boxStyle(project?.state.identities[activeId],geometry).class_name;
 const classShown=!hiddenClasses[className];
 const displayedGeometries=[...new Set([...boxKeys(active),geometry])].filter(g=>!hiddenClasses[boxStyle(project?.state.identities[activeId],g).class_name]);
 const boxEntries=observations.flatMap(o=>boxKeys(o).filter(g=>!hiddenClasses[boxStyle(project?.state.identities[o.identity_uuid],g).class_name]).map(g=>({o,g,box:getBox(o,g)!}))).sort((a,b)=>Number(b.o.identity_uuid===activeId&&b.g===geometry)-Number(a.o.identity_uuid===activeId&&a.g===geometry));
 const hitBox=(p:[number,number])=>hitCanvasBox(boxEntries,p,7/view.scale,entry=>boxStyle(project?.state.identities[entry.o.identity_uuid],entry.g).class_name===className);
 const selectHit=(hit:typeof boxEntries[number])=>{useStore.getState().selectPerson(hit.o.identity_uuid);useStore.setState({geometry:hit.g});onSelectTrack?.(hit.o.identity_uuid);};
 const selectLabel=(badge:CanvasBadge)=>{useStore.getState().selectPerson(badge.identity);useStore.setState({geometry:badge.geometry});onSelectTrack?.(badge.identity);};
 const hitBadge=(screen:[number,number])=>hitLabel(badges.filter(badge=>badge.interactive),screen);
 const editBadge=(screen:[number,number])=>{
  const badge=hitBadge(screen),p=toSource(...screen,view);
  const selected=boxEntries.find(entry=>entry.o.identity_uuid===activeId&&entry.g===geometry);
  // A displaced label must not intercept editing of the selected class beneath it.
  // Right-click still addresses the label and offers every box under the pointer.
  if(tool==='select'&&badge&&badge.className!==className&&selected&&(contains(selected.box,p)||edgeHit(selected.box,p,7/view.scale)))return;
  return badge;
 };
 const hitSelectedHandle=(screen:[number,number])=>{
  if(tool!=='select')return;
  const entry=boxEntries.find(({o,g})=>o.identity_uuid===activeId&&g===geometry);if(!entry)return;
  // Only the eight visible handles get priority over labels, never a whole edge.
  const handle=resizeHandles(entry.box).find(({x,y})=>Math.abs(screen[0]-(x*view.scale+view.x))<=5&&Math.abs(screen[1]-(y*view.scale+view.y))<=5);
  return handle?{...entry,edge:handle.edge}:undefined;
 };
 // Display-only mask. Follow live gesture coordinates without editing the domain.
 const focusBoxes:Box[]=dimOutside&&activeId&&!hiddenIds[activeId]?displayedGeometries.flatMap(g=>{
  const editing=preview&&gesture.current?.activeId===activeId&&gesture.current.videoId===videoId&&gesture.current.frame===frame;
  const linked=active?.geometry_link==='equal'&&gesture.current?.geometry==='person_ext';
  const box=editing&&(gesture.current?.geometry===g||linked)?preview:getBox(active,g);
  return box?[box]:[];
 }):[];
 const point=(e:{clientX:number;clientY:number}):[number,number]=>{const r=host.current!.getBoundingClientRect();return [e.clientX-r.left,e.clientY-r.top]};
 function finish(){
  const g=gesture.current;if(!g)return;gesture.current=null;setPreview(null);
  if(!editable()||g.videoId!==videoId||g.frame!==frame)return;
  const s=useStore.getState();
  if(g.kind==='pan'){setCursor(spaceDown.current||tool==='hand'?'grab':'default');return;}
  if(g.moved&&g.box&&g.box[2]>g.box[0]&&g.box[3]>g.box[1]){
   const skipInterpolation=skipNext&&g.kind==='draw'&&!getBox(active,g.geometry);
   const saved=s.setBox(g.geometry,g.box,undefined,{...g,skipInterpolation});
   if(saved&&skipInterpolation)setSkipNext(false);
   return;
  }
  if(g.moved)return;
  if(tool==='hand')return;
  const candidates=showProposals?proposals.filter(p=>contains(p.box,g.start)):[];
  if(g.alt&&candidates.length){cycle.current=(cycle.current+1)%candidates.length;s.toast(`Proposal ${cycle.current+1} / ${candidates.length} · ${candidates[cycle.current].geometry} · ${Math.round(candidates[cycle.current].confidence*100)}%. Click to attach.`);return;}
  const hit=hitBox(g.start);
  if(hit){selectHit(hit);return;}
  if(candidates.length){if(!activeId){s.toast('Press N or select a track before accepting a suggestion');return;}const p=candidates[cycle.current%candidates.length];s.setBox(p.geometry,p.box,p);cycle.current=0;return;}
 }
 function chooseTool(value:CanvasTool){if(!editable())return;finish();spaceDown.current=false;setTool(value);setCursor(value==='hand'?'grab':value==='draw'?'crosshair':'default');host.current?.focus();}
 useEffect(()=>{const key=(e:KeyboardEvent)=>{if(e.defaultPrevented||e.ctrlKey||e.metaKey||e.altKey||e.shiftKey||e.repeat||!ready||menuOpen.current||hasOpenOverlay())return;const target=e.target as HTMLElement;if(target.closest('input,textarea,select,[role=combobox],[role=slider],[contenteditable=true]'))return;const next=({v:'select',b:'draw',h:'hand'} as Record<string,CanvasTool>)[e.key.toLowerCase()];if(next){e.preventDefault();chooseTool(next);}};window.addEventListener('keydown',key);return()=>window.removeEventListener('keydown',key)},[tool,ready,view,activeId,geometry]);
 useImperativeHandle(ref,()=>({toggleSkip,tool:chooseTool,finish,cancel:()=>{gesture.current=null;setPreview(null);setSkipNext(false)},fit,zoom,space:(down)=>{spaceDown.current=down;if(down){panned.current=false;setCursor('grab');return false;}setCursor(tool==='hand'?'grab':tool==='draw'?'crosshair':'default');return panned.current;},isReady:editable}));
 function down(e:React.PointerEvent){
  if((e.target as HTMLElement).closest('[data-canvas-ui]')||e.button!==0||!editable()||!video)return;
  const screen=point(e),pan=spaceDown.current||tool==='hand',handle=!pan&&!e.altKey?hitSelectedHandle(screen):undefined,badge=handle?undefined:editBadge(screen);
  if(badge&&!pan){onAction?.('pause');gesture.current=null;setPreview(null);selectLabel(badge);host.current?.focus();return;}
  const p=toSource(...screen,view),hit=hitBox(p);
  if(!pan&&(!classShown||hiddenIds[activeId])&&!(tool==='select'&&hit)){useStore.getState().toast('Show the selected class and track to edit its boxes');return;}
  onAction?.('pause');e.currentTarget.setPointerCapture(e.pointerId);host.current?.focus();autoFit.current=false;
  let kind:Gesture['kind']='click',box:Box|null=null,edge='',who=activeId,g=geometry;
  if(pan){kind='pan';setCursor('grabbing');}
  else if(handle){box=handle.box;edge=handle.edge;kind='resize';who=handle.o.identity_uuid;g=handle.g;selectHit(handle);}
  else if(activeId&&(e.altKey||tool==='draw'||!getBox(active,geometry))){kind='draw';}
  else if(hit){box=hit.box;edge=edgeHit(box,p,7/view.scale);kind=edge?'resize':'move';who=hit.o.identity_uuid;g=hit.g;selectHit(hit);}
  else if(activeId&&!getBox(active,geometry)){kind='draw';}
  else if(tool==='draw'&&!activeId){useStore.getState().toast('Create or select a track before drawing a box');}
  gesture.current={kind,start:p,screen,box,original:box,edge,videoId,frame,activeId:who,geometry:g,moved:false,alt:e.altKey,view};
 }
 function move(e:React.PointerEvent){
  if(!editable()||!video)return;const screen=point(e),g=gesture.current,p=toSource(...screen,g?.view||view);
  if(g&&(g.videoId!==videoId||g.frame!==frame)){gesture.current=null;setPreview(null);return;}
  if(!g){if(spaceDown.current||tool==='hand'){setCursor('grab');return;}const handle=!e.altKey&&hitSelectedHandle(screen);if(handle){setCursor(resizeCursor(handle.edge));return;}if(editBadge(screen)){setCursor('pointer');return;}if(tool==='draw'){setCursor('crosshair');return;}const hit=hitBox(p);if(hit){const edge=edgeHit(hit.box,p,7/view.scale);setCursor(!edge?'move':resizeCursor(edge));}else setCursor(activeId&&!getBox(active,geometry)?'crosshair':'default');return;}
  if(Math.hypot(screen[0]-g.screen[0],screen[1]-g.screen[1])>3)g.moved=true;
  if(!g.moved)return;
  if(g.kind==='pan'){panned.current=true;setView({...g.view,x:g.view.x+screen[0]-g.screen[0],y:g.view.y+screen[1]-g.screen[1]});return;}
  if(g.kind==='draw')g.box=normalized(g.start,p,video.width,video.height);
  else if(g.kind==='resize')g.box=resizeBox(g.original!,p,g.edge,video.width,video.height);
  else if(g.kind==='move')g.box=moveBox(g.original!,p[0]-g.start[0],p[1]-g.start[1],video.width,video.height);
  setPreview(g.box);
 }
 function zoom(factor:number){finish();if(!ready)return;autoFit.current=false;const screen:[number,number]=[size.w/2,size.h/2],p=toSource(...screen,view),scale=clamp(view.scale*factor,.04,20);setView({scale,x:screen[0]-p[0]*scale,y:screen[1]-p[1]*scale});}
 function context(e:React.MouseEvent){
  if(!editable()||(e.target as HTMLElement).closest('[data-canvas-ui]')){e.preventDefault();return;}
  onAction?.('pause');gesture.current=null;setPreview(null);spaceDown.current=false;
  const screen=point(e),p=toSource(...screen,view),badge=hitBadge(screen),hit=badge?undefined:hitBox(p);
  const target=badge?{identity:badge.identity,geometry:badge.geometry}:hit?{identity:hit.o.identity_uuid,geometry:hit.g}:null;
  const hits=boxEntries.filter(entry=>contains(entry.box,p)||edgeHit(entry.box,p,7/view.scale)).map(entry=>({identity:entry.o.identity_uuid,geometry:entry.g}));
  if(target&&!hits.some(h=>h.identity===target.identity&&h.geometry===target.geometry))hits.unshift(target);
  setMenuHits(hits);setMenuTarget(target);if(badge)selectLabel(badge);else if(hit)selectHit(hit);menuDialog.current=false;
 }
 function menuAction(action:string){if(!editable())return;finish();if(['splitTrack','mergeTracks','id','copyClass','hiddenRange','restoreRange','canvasSettings','interpolateRange'].includes(action)){menuDialog.current=true;onAction?.(action);return;}const s=useStore.getState();if(action==='new'){if(onNewTrack)onNewTrack();else s.newPerson();setTool('draw');}else if(action==='copy')s.copyPrevious();else if(action==='hide')s.togglePersonVisibility(s.activeId);else if(action==='focus')s.focusPerson(s.activeId);else if(action==='delete')s.setBox(s.geometry,null);else if(action==='undo')s.undo();else if(action==='redo')s.redo();}
 const menuPerson=project?.state.identities[menuTarget?.identity||''];
 const menuIdentity=menuTarget?.identity||activeId,menuGeometry=menuTarget?.geometry||geometry;
 const previous=menuIdentity&&currentObservation(project,videoId,frame-1,menuIdentity);
 const canCopyPrevious=!!getBox(previous||undefined,menuGeometry)&&!getBox(currentObservation(project,videoId,frame,menuIdentity),menuGeometry);
 const item=(label:string,icon:React.ReactNode,action:()=>void,disabled=false,key?:string,danger=false)=><ContextMenu.Item className={danger?'canvas-menu-danger':''} disabled={disabled} onSelect={action}>{icon}<span>{label}</span>{key&&<kbd>{key}</kbd>}</ContextMenu.Item>;
 function wheel(e:React.WheelEvent){e.preventDefault();if(!editable()||gesture.current)return;autoFit.current=false;const screen=point(e),p=toSource(...screen,view),scale=clamp(view.scale*Math.exp(-e.deltaY*.0015),.04,20);setView({scale,x:screen[0]-p[0]*scale,y:screen[1]-p[1]*scale});}
 const currentGesture=gesture.current?.videoId===videoId&&gesture.current.frame===frame?gesture.current:null;
 const renderBoxes=boxEntries.map(({o,g,box})=>{
  const selected=o.identity_uuid===activeId&&g===geometry;
  const editing=currentGesture?.activeId===o.identity_uuid&&currentGesture.geometry===g;
  const linkedPreview=preview&&o.geometry_link==='equal'&&currentGesture?.geometry==='person_ext'&&currentGesture.activeId===o.identity_uuid;
  return {key:o.id+g,g,box:editing&&preview?preview:linkedPreview?preview:box,person:project!.state.identities[o.identity_uuid],selected};
 });
 if(preview&&currentGesture?.kind==='draw'&&!getBox(active,currentGesture.geometry))renderBoxes.unshift({key:'drawing',g:currentGesture.geometry,box:preview,person:project!.state.identities[activeId],selected:true});
 const labels=renderBoxes.filter(({box})=>box[2]*view.scale+view.x>=0&&box[0]*view.scale+view.x<size.w&&box[3]*view.scale+view.y>=0&&box[1]*view.scale+view.y<size.h).map(({key,g,box,person,selected})=>({key,x:box[0]*view.scale+view.x,y:box[1]*view.scale+view.y,className:boxStyle(person,g).class_name,id:displayLabels[person?.id||'']?.label||(person?.person_id!=null?'#'+person.person_id:person?.name||'Draft'),color:displayColor(person,g),selected,identity:person?.id||'',geometry:g,interactive:key!=='drawing'&&!!person}));
 const editingBox=!!preview&&currentGesture?.moved&&currentGesture.kind!=='pan';
 const obstacles=renderBoxes.map(({box})=>({x:box[0]*view.scale+view.x,y:box[1]*view.scale+view.y,width:(box[2]-box[0])*view.scale,height:(box[3]-box[1])*view.scale}));
 const badges=layoutLabels(editingBox||preferences.labels==='hidden'?[]:preferences.labels==='selected'?labels.filter(label=>label.selected):labels,{width:size.w,height:size.h},measureLabelText,preferences.labels==='smart'?'unselected':preferences.labels==='ids',obstacles);
 const measured=ready&&renderBoxes.find(entry=>entry.selected);
 const dimension=(n:number)=>Number(n.toFixed(2)).toLocaleString(undefined,{maximumFractionDigits:2});
 const drawBox=(box:Box,g:Geometry,key:string,selected=false,color=boxStyle(undefined,g).color)=>{
  const [x1,y1,x2,y2]=box;
  return <Group key={key} opacity={selected?1:.75}>
   <Rect x={x1} y={y1} width={x2-x1} height={y2-y1} stroke={color} strokeWidth={(selected?2:1.3)/view.scale} dash={!VISIBLE_ONLY&&g==='person_visible'?[6/view.scale,4/view.scale]:undefined}/>
  </Group>;
 };
 // Retain the last committed scene as one immutable image/overlay pair. Rendering
 // requested-frame boxes over the previous image would look smooth but be wrong.
 const scene=ready?<Stage width={size.w} height={size.h} listening={false}><Layer listening={false}><Group x={view.x} y={view.y} scaleX={view.scale} scaleY={view.scale}><KImage image={displayedImage} width={video.width} height={video.height}/></Group></Layer>{focusBoxes.length>0&&<Layer listening={false}><Group x={view.x} y={view.y} scaleX={view.scale} scaleY={view.scale}>
   <Rect width={video.width} height={video.height} fill="black" opacity={.38}/>
   {focusBoxes.map(([x1,y1,x2,y2],i)=><Rect key={i} x={x1} y={y1} width={x2-x1} height={y2-y1} fill="black" globalCompositeOperation="destination-out"/>)}
  </Group></Layer>}<Layer listening={false}><Group x={view.x} y={view.y} scaleX={view.scale} scaleY={view.scale}>
   {showProposals&&proposals.map((p,i)=><Group key={p.id} opacity={.55}><Rect x={p.box[0]} y={p.box[1]} width={p.box[2]-p.box[0]} height={p.box[3]-p.box[1]} stroke="#f2bd6b" strokeWidth={1/view.scale} dash={[2/view.scale,5/view.scale]}/><Text text={`? ${Math.round(p.confidence*100)}`} x={p.box[0]} y={p.box[1]+3/view.scale} fontSize={10/view.scale} fill="#ffcf87"/></Group>)}
   {renderBoxes.slice().reverse().map(({key,g,box,person,selected})=>drawBox(box,g,key,selected,displayColor(person,g)))}
  </Group><CanvasLabels badges={badges}/><Group x={view.x} y={view.y} scaleX={view.scale} scaleY={view.scale}>
   {renderBoxes.filter(({selected})=>selected).flatMap(({key,box,person,g})=>resizeHandles(box).map(({x,y,edge})=><Rect key={key+edge} x={x-3/view.scale} y={y-3/view.scale} width={6/view.scale} height={6/view.scale} fill="#10161b" stroke={displayColor(person,g)} strokeWidth={1/view.scale}/>))}
  </Group></Layer></Stage>:null;
 useLayoutEffect(()=>{
  if(scene&&video)lastComplete.current={videoId,frame,scene,badges,width:video.width,height:video.height};
  else if(lastComplete.current?.videoId!==videoId)lastComplete.current=null;
 });
 const presented=scene&&video?{videoId,frame,scene,badges,width:video.width,height:video.height}:lastComplete.current?.videoId===videoId?lastComplete.current:null;
 return <ContextMenu.Root onOpenChange={open=>{menuOpen.current=open}}><ContextMenu.Trigger asChild disabled={!ready}><div className="canvas-host" ref={host} tabIndex={0} role="application" aria-label="Video annotation canvas" data-testid="canvas" data-frame={ready?frame:'loading'} data-displayed-frame={presented?.frame??''} data-buffering={!!presented&&!ready} aria-busy={!ready&&!!video} data-scale={view.scale} data-tool={tool} data-offset-x={view.x} data-offset-y={view.y} data-labels={JSON.stringify(presented?presented.badges.map(({key,x,y,width,identity,geometry,className,interactive,color,name})=>({key,x,y,width,height:LABEL_HEIGHT,identity,geometry,className,interactive,color,name})):[])} onContextMenu={context} onPointerDown={down} onPointerMove={move} onPointerUp={finish} onPointerCancel={()=>{gesture.current=null;setPreview(null)}} onWheel={wheel} style={{cursor:ready?cursor:'progress'}}>
  {presented?.scene}
  {!ready&&<FrameStatus buffered={!!presented} failed={!!error}><div className={presented?'canvas-buffering':'canvas-loading'} data-canvas-ui role="status">{error?<><span>{error}{presented&&` Showing frame ${presented.frame}.`}</span><Button variant="outline" size="sm" onClick={()=>{setFrameError(null);setRetryFrame(value=>value+1);}}>Retry frame</Button></>:<span>{video?`Loading frame ${frame}…${presented?` Showing frame ${presented.frame}.`:''}`:'Import a video to begin'}</span>}</div></FrameStatus>}
  {ready&&<div className="canvas-corner">{video.width} × {video.height}<span>{Math.round(view.scale*100)}%</span><span>Source pixels</span></div>}
  {measured&&<output className="canvas-dimensions" aria-label="Box dimensions" data-testid="box-dimensions" data-width={measured.box[2]-measured.box[0]} data-height={measured.box[3]-measured.box[1]}><span>{dimension(measured.box[2]-measured.box[0])} × {dimension(measured.box[3]-measured.box[1])}</span> source px</output>}
  {ready&&activeId&&skipNext&&<div className="canvas-hint" role="status">Next new box skips interpolation · <kbd>Esc</kbd> to cancel</div>}
  {ready&&!activeId&&<div className="canvas-hint">Press <kbd>N</kbd> to start a track · Drag to draw</div>}
 </div></ContextMenu.Trigger><ContextMenu.Portal><ContextMenu.Content className="canvas-context-menu" collisionPadding={10} onKeyDown={e=>{if(e.currentTarget.dataset.state!=='closed')e.stopPropagation()}} onKeyUp={e=>{if(e.currentTarget.dataset.state!=='closed')e.stopPropagation()}} onContextMenu={e=>e.preventDefault()} onCloseAutoFocus={e=>{e.preventDefault();if(!menuDialog.current)host.current?.focus();}}>
  <ContextMenu.Label className="canvas-menu-label">{menuTarget?'Selected box':'Canvas'}{menuTarget&&<strong>Track {menuPerson?.person_id??'—'} · {boxStyle(menuPerson,menuTarget.geometry).class_name}</strong>}</ContextMenu.Label>
  {menuHits.length>1&&<><ContextMenu.Sub><ContextMenu.SubTrigger><MousePointer2/><span>Select overlapping box</span><ChevronRight className="ml-auto"/></ContextMenu.SubTrigger><ContextMenu.Portal><ContextMenu.SubContent className="canvas-context-menu" collisionPadding={10}>{menuHits.map(hit=>{const p=project?.state.identities[hit.identity];return <ContextMenu.Item key={hit.identity+':'+hit.geometry} onSelect={()=>{useStore.getState().selectPerson(hit.identity);useStore.setState({geometry:hit.geometry});onSelectTrack?.(hit.identity);setTool('select')}}><i className="canvas-menu-color" style={{background:displayColor(p,hit.geometry)}}/><span>Track {p?.person_id??'—'} · {boxStyle(p,hit.geometry).class_name}</span>{hit.identity===activeId&&hit.geometry===geometry&&<Check className="ml-auto"/>}</ContextMenu.Item>})}</ContextMenu.SubContent></ContextMenu.Portal></ContextMenu.Sub><ContextMenu.Separator className="canvas-menu-separator"/></>}
  {menuTarget&&<>
   {item('Change ID or class…',<Tags/>,()=>menuAction('id'),!onAction,'I')}
   {onAssignPerson&&item('Assign to shared person…',<Tags/>,()=>{finish();menuDialog.current=true;onAssignPerson();})}
   {item('Split track…',<Scissors/>,()=>menuAction('splitTrack'),!onAction)}
   {item('Merge tracks…',<Merge/>,()=>menuAction('mergeTracks'),!onAction)}
   {item('Copy to class…',<CopyToClassIcon/>,()=>menuAction('copyClass'),!onAction)}
   {item('Copy previous box',<CopyPreviousBoxIcon/>,()=>menuAction('copy'),!canCopyPrevious,'C')}
   <ContextMenu.Separator className="canvas-menu-separator"/>
   {item('Hide track',<EyeOff/>,()=>menuAction('hide'))}
   {item('Focus track',<Focus/>,()=>menuAction('focus'))}
   <ContextMenu.Separator className="canvas-menu-separator"/>
   {item('Delete box on this frame',<Trash2/>,()=>menuAction('delete'),false,'Delete',true)}
   {item('Delete boxes in range…',<DeleteRangeIcon/>,()=>menuAction('hiddenRange'),!onAction,'⇧ Delete')}
   {item('Interpolate between frames…',<WandSparkles/>,()=>menuAction('interpolateRange'),!onAction,'⇧ K')}
   {item('Restore deleted range…',<RestoreRangeIcon/>,()=>menuAction('restoreRange'),!onAction)}
   <ContextMenu.Separator className="canvas-menu-separator"/>
  </>}
  {!menuTarget&&item('Copy previous box',<CopyPreviousBoxIcon/>,()=>menuAction('copy'),!canCopyPrevious,'C')}
  {activeId&&item(skipNext?'Cancel interpolation skip':'Skip interpolation for the next box',<WandSparkles/>,toggleSkip)}
  {item('New track',<Plus/>,()=>menuAction('new'),!ready,'N')}
  {item('Select and move',<MousePointer2/>,()=>chooseTool('select'),!ready,'V')}
  {item('Draw box',<SquareDashed/>,()=>chooseTool('draw'),!ready,'B')}
  {item('Hand tool',<Hand/>,()=>chooseTool('hand'),!ready,'H')}
  {item('Fit video',<Maximize/>,()=>{finish();fit()},!ready,'0')}
  <ContextMenu.Separator className="canvas-menu-separator"/>
  {onColorModeChange&&<><ContextMenu.RadioGroup value={colorMode} onValueChange={value=>onColorModeChange(value as 'class'|'track')}><ContextMenu.RadioItem aria-label="View by class" value="class">View by class</ContextMenu.RadioItem><ContextMenu.RadioItem aria-label="View by track" value="track">View by track</ContextMenu.RadioItem></ContextMenu.RadioGroup><ContextMenu.Separator className="canvas-menu-separator"/></>}
  {item('Canvas settings…',<Settings2/>,()=>menuAction('canvasSettings'),!onAction)}
  {item('Undo',<Undo2/>,()=>menuAction('undo'),!useStore.getState().history.length,'Ctrl Z')}
  {item('Redo',<Redo2/>,()=>menuAction('redo'),!useStore.getState().redoStack.length,'Ctrl ⇧ Z')}
 </ContextMenu.Content></ContextMenu.Portal></ContextMenu.Root>;
});
