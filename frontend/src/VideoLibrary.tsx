import {Suspense,lazy} from 'react';
import {ChartNoAxesCombined,Database} from 'lucide-react';
const Lab=lazy(()=>import('./benchmarks/Lab'));
import {AttributeBuilder} from './AttributeBuilder';
import type {ObjectType} from './attribute-types';
import {Textarea} from './components/ui/textarea';
import {Card, CardHeader, CardTitle, CardDescription, CardContent, CardFooter} from './components/ui/card';
import {useEffect, useMemo, useRef, useState} from 'react';
import {Settings2, Scissors, ArrowLeft, FolderOpen, ArrowRight, BookOpen, Check, CheckCircle2, ChevronRight, FileVideo2, FolderArchive, HardDrive, LayoutGrid, LoaderCircle, LockKeyhole, Play, Plus, Search, Trash2, Upload} from 'lucide-react';
import {api, post} from './api';
import {frameImageCache} from './frame-image-cache';
import {boxKeys, type Project, type Video} from './types';
import {useStore} from './store';
import {Button} from './components/ui/button';
import {Input} from './components/ui/input';
import {Badge} from './components/ui/badge';
import {Table, TableHeader, TableBody, TableRow, TableHead, TableCell} from './components/ui/table';
import './library-table.css';
import {Modal} from './components/AppDialog';
import {Onboarding} from './components/Onboarding';
import {APP_VERSION} from './release';
import type {CameraSession} from './multicam';

export type LibraryVideo = Video & {project_id: string; project_name: string; finished: boolean; created_at?: string | null; updated_at?: string | null};
type FrameCache = {video_id:string;bytes:number;cached_frames:number;state:string;active:boolean;can_clear:boolean};
function storageSize(bytes:number){return bytes < 1024 ? `${bytes} B` : bytes < 1024**2 ? `${(bytes/1024).toFixed(1)} KB` : bytes < 1024**3 ? `${(bytes/1024**2).toFixed(1)} MB` : `${(bytes/1024**3).toFixed(2)} GB`;}
type RestoreJob = {id: string; status: string; error?: string; restored_project_id?: string};
type DeletingProject = {id: string; name: string; project?: Project; loading: boolean; error: string; conflict: boolean};
const message = (error: unknown) => error instanceof Error ? error.message : String(error);

function VideoTimestamp({value}: {value?: string | null}) {
  const date = value ? new Date(value) : null;
  if (!date || !Number.isFinite(date.getTime())) return <span className="video-table-date-unavailable" aria-label="Date unavailable">—</span>;
  return <time className="video-table-date" dateTime={value!} title={date.toLocaleString()}>
    <span>{date.toLocaleDateString(undefined, {day: 'numeric', month: 'short', year: 'numeric'})}</span>
    <small>{date.toLocaleTimeString(undefined, {hour: '2-digit', minute: '2-digit'})}</small>
  </time>;
}


function lastPosition(videos: LibraryVideo[]) {
  try {
    const projectId = localStorage.getItem('frameinsight:lastProject');
    if (!projectId) return null;
    const position = JSON.parse(localStorage.getItem('frameinsight:position:' + projectId) || 'null');
    const video = videos.find(v => v.project_id === projectId && v.id === position?.videoId);
    if (!video || video.status !== 'ready' || !Number.isSafeInteger(position.frame)) return null;
    return {video, frame: Math.max(0, Math.min(video.frame_count - 1, position.frame))};
  } catch { return null; }
}

export function VideoLibrary({onOpen, onNew, selectedProject, onSelectProject, onNewProject, onSettings, onTrim, onOpenSession}: {onOpen: (p: string, v: string) => Promise<void>; onNew: () => void; selectedProject:string|null; onSelectProject:(id:string|null)=>void; onNewProject:()=>void;onSettings:(id:string)=>void;onTrim:()=>void;onOpenSession?:(session:CameraSession)=>Promise<void>}) {
  const [lab,setLab]=useState<'bench'|'data'|null>(null);
  const [projects,setProjects]=useState<{id:string;name:string;classes:string[]|string}[]>([]);
  const [frameCaches,setFrameCaches]=useState<Record<string,FrameCache>>({});
  const [cacheSelection,setCacheSelection]=useState<string[]>([]);
  const [clearingCache,setClearingCache]=useState(false);
  const [cacheNotice,setCacheNotice]=useState('');
  const [cacheRefresh,setCacheRefresh]=useState(0);
  const [deleting, setDeleting] = useState<LibraryVideo | null>(null);
  const [deletingSession, setDeletingSession] = useState<CameraSession | null>(null);
  const [deletingProject, setDeletingProject] = useState<DeletingProject | null>(null);
  const [confirmProjectName, setConfirmProjectName] = useState('');
  const deletionRequest = useRef(0);
  const [videos, setVideos] = useState<LibraryVideo[]>([]);
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<'all' | 'progress' | 'finished'>('all');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState('');
  const [restore, setRestore] = useState<RestoreJob | null>(null);
  const [guide, setGuide] = useState(false);
  const [sessions, setSessions] = useState<CameraSession[]>([]);
  const [sessionsLoading, setSessionsLoading] = useState(false);
  const [sessionsError, setSessionsError] = useState('');
  const [sessionsRefresh, setSessionsRefresh] = useState(0);
  const sessionsEnabled = !!onOpenSession;
  useEffect(() => {
    let gone = false;
    void Promise.all([api<LibraryVideo[]>('/video-library'),api<{id:string;name:string;classes:string[]|string}[]>('/projects')]).then(([rows,groups]) => { if (!gone) {setVideos(rows);setProjects(groups);} }).catch(e => { if (!gone) setError(message(e)); }).finally(() => { if (!gone) setLoading(false); });
    return () => { gone = true; };
  }, []);
  useEffect(() => {
    setSessions([]); setSessionsError('');
    if (!selectedProject || !sessionsEnabled) {setSessionsLoading(false); return;}
    let gone = false;
    setSessionsLoading(true);
    void api<CameraSession[]>(`/projects/${selectedProject}/camera-sessions`).then(rows => {
      if (!gone) setSessions(rows);
    }).catch(error => {if (!gone) setSessionsError(message(error));}).finally(() => {if (!gone) setSessionsLoading(false);});
    return () => {gone = true;};
  }, [selectedProject, sessionsEnabled, sessionsRefresh]);
  useEffect(() => {
    if (!restore?.id || ['completed', 'failed'].includes(restore.status)) return;
    let gone = false;
    const timer = setInterval(() => void api<RestoreJob>('/jobs/' + restore.id).then(job => { if (!gone) setRestore(job); }).catch(e => {
      if (!gone) { setError(message(e)); setRestore({...restore, status: 'failed'}); }
    }), 1000);
    return () => { gone = true; clearInterval(timer); };
  }, [restore?.id, restore?.status]);
  useEffect(()=>{
    setCacheSelection([]);setFrameCaches({});
    if(!selectedProject)return;
    let gone=false;
    void Promise.all(videos.filter(video=>video.project_id===selectedProject).map(async video=>{
      try{return await api<FrameCache>(`/videos/${video.id}/frame-cache`);}catch{return null;}
    })).then(rows=>{if(!gone)setFrameCaches(Object.fromEntries(rows.filter((row):row is FrameCache=>!!row).map(row=>[row.video_id,row])));});
    return()=>{gone=true};
  },[selectedProject,videos,cacheRefresh]);
  async function clearSelectedCache(){
    if(busy)return;setBusy('frame-cache');setError('');setCacheNotice('');
    let bytes=0,cleared=0;const warnings:string[]=[];
    try{
      for(const id of cacheSelection){
        const result=await api<FrameCache&{bytes_freed:number;cleanup_warning?:string}>(`/videos/${id}/frame-cache?confirmed=true`,{method:'DELETE'});
        frameImageCache.invalidatePrefix(`${id}:`);
        bytes+=result.bytes_freed;cleared++;setFrameCaches(current=>({...current,[id]:result}));
        setCacheSelection(current=>current.filter(videoId=>videoId!==id));
        if(result.cleanup_warning)warnings.push(result.cleanup_warning);
      }
      setCacheNotice(`${storageSize(bytes)} freed from ${cleared} ${cleared===1?'video':'videos'}. Videos and annotations are kept. Exact frames will be prepared again when you open them.${warnings.length?' '+warnings.join(' '):''}`);
      setClearingCache(false);
    }catch(error){setError(message(error));}
    finally{setBusy('');}
  }
  const resume = useMemo(() => lastPosition(videos), [videos]);
  const projectVideos=videos.filter(v=>v.project_id===selectedProject);
  const selected=projects.find(p=>p.id===selectedProject);
  const shown = projectVideos.filter(v => (v.name + ' ' + v.project_name).toLowerCase().includes(query.toLowerCase()) && (filter === 'all' || (filter === 'finished' ? v.finished : !v.finished)));
  const finished = projectVideos.filter(v => v.finished).length;
  function openVideo(video: LibraryVideo) {
    setBusy(video.id); setError('');
    void onOpen(video.project_id, video.id).catch(e => { setError(message(e)); setBusy(''); });
  }
  function deleteVideo() {
    if (!deleting) return;
    const target = deleting;
    setBusy(target.id); setError('');
    void api<{cleanup_warning?: string}>(`/videos/${target.id}?confirmed=true`, {method: 'DELETE'}).then(async result => {
      setVideos(list => list.filter(v => v.id !== target.id)); setDeleting(null);
      setSessionsRefresh(value => value + 1);
      await useStore.getState().forgetProject(target.project_id);
      if (result.cleanup_warning) setError(result.cleanup_warning);
    }).catch(e => setError(message(e))).finally(() => setBusy(''));
  }
  async function prepareProjectDeletion(target: {id: string; name: string}) {
    const request = ++deletionRequest.current;
    setConfirmProjectName(''); setError('');
    setDeletingProject({...target, loading: true, error: '', conflict: false});
    try {
      const store = useStore.getState();
      if (store.project?.id === target.id) await store.saveNow();
      const project = await api<Project>('/projects/' + target.id);
      if (request === deletionRequest.current) setDeletingProject({id: target.id, name: project.name, project, loading: false, error: '', conflict: false});
    } catch (error) {
      if (request === deletionRequest.current) setDeletingProject({...target, loading: false, error: message(error), conflict: false});
    }
  }
  function cancelProjectDeletion() {if (busy) return; deletionRequest.current++; setDeletingProject(null); setConfirmProjectName('');}
  async function deleteProject() {
    const target = deletingProject;
    if (!target?.project || target.conflict || busy || confirmProjectName !== target.name) return;
    setBusy(target.id);
    try {
      const result = await useStore.getState().deleteProject(target.id, target.project.revision);
      setProjects(rows => rows.filter(project => project.id !== target.id));
      setVideos(rows => rows.filter(video => video.project_id !== target.id));
      setSessions(rows => rows.filter(session => session.project_id !== target.id));
      if (selectedProject === target.id) {setQuery(''); onSelectProject(null);}
      setDeletingProject(null); setConfirmProjectName('');
      if (result.cleanup_warning) setError(result.cleanup_warning);
    } catch (error) {
      const conflict = error instanceof Error && 'status' in error && error.status === 409;
      setDeletingProject({...target, conflict, error: conflict ? 'This project changed or is busy. Reload the deletion details and confirm again when its current work has finished.' : message(error)});
    } finally {setBusy('');}
  }
  if(lab&&selectedProject)return <Suspense fallback={<p>Loading workspace…</p>}><Lab mode={lab} pid={selectedProject} videos={projectVideos.filter(v=>v.status==='ready')} back={()=>setLab(null)}/></Suspense>
  return (
    <main className="video-library">
      <div className="library-heading">
        <div><span className="library-kicker">YOUR WORKSPACE</span><h1>{selected?.name||'Your projects'}</h1><p>{selectedProject?'Videos in this project share the same classes.':'Group related videos and classes in a project.'}</p></div>
        <div className="library-actions"><Button variant="outline" size="sm" onClick={onTrim}><Scissors size={16}/>Trim sections</Button>{selectedProject&&<><Button variant="outline" disabled={!!busy} onClick={()=>onSettings(selectedProject)}><Settings2 size={16}/>Project settings</Button>{selected&&<Button variant="ghost" size="icon-sm" aria-label={'Delete project '+selected.name} title="Delete project" disabled={!!busy} onClick={()=>void prepareProjectDeletion(selected)}><Trash2 size={16}/></Button>}</>}<Button variant="outline" size="sm" onClick={() => setGuide(true)}><BookOpen size={16}/>Start guide</Button><Button size="sm" onClick={selectedProject?onNew:onNewProject}><Plus size={17}/>{selectedProject?'New video':'New project'}</Button></div>
      </div>
      <div className="library-body">
        {error && !deleting && !deletingProject && !deletingSession && !clearingCache && <p role="alert" className="error">{error}</p>}
        {loading&&!selectedProject&&<p role="status">Loading your projects…</p>}
        {selectedProject&&<Button variant="ghost" size="sm" className="project-back" onClick={()=>{setQuery('');onSelectProject(null)}}><ArrowLeft size={15}/>All projects</Button>}
        {!selectedProject&&<><label className="video-search"><Search size={17}/><Input aria-label="Search projects" placeholder="Search projects…" value={query} onChange={e=>setQuery(e.target.value)}/></label><div className="project-folders">{projects.filter(p=>p.name.toLowerCase().includes(query.toLowerCase())).map(p=>{const classes:string[]=typeof p.classes==='string'?JSON.parse(p.classes):p.classes||[];return <Card className="project-folder gap-4 py-4 shadow-none" key={p.id}>
          <CardHeader className="px-4"><CardTitle className="flex items-start gap-2"><FolderOpen size={17} className="mt-0.5 shrink-0 text-muted-foreground"/>{p.name}</CardTitle><CardDescription>{videos.filter(v=>v.project_id===p.id).length} {videos.filter(v=>v.project_id===p.id).length===1?'video':'videos'}{!videos.some(v=>v.project_id===p.id)&&' · Empty project'}</CardDescription></CardHeader>
          <CardContent className="px-4 text-sm text-muted-foreground">{classes.join(' · ')||'Add classes when you annotate'}</CardContent>
          <CardFooter className="mt-auto px-4"><Button variant="outline" size="sm" data-testid={'open-project-'+p.id} onClick={()=>{setQuery('');onSelectProject(p.id)}}>Open project<ChevronRight size={14}/></Button><Button variant="ghost" size="icon-sm" className="ml-auto" aria-label={'Edit project '+p.name} title="Project settings" onClick={()=>onSettings(p.id)}><Settings2 size={16}/></Button><Button variant="ghost" size="icon-sm" aria-label={'Delete project '+p.name} title="Delete project" disabled={!!busy} onClick={()=>void prepareProjectDeletion(p)}><Trash2 size={16}/></Button></CardFooter>
        </Card>})}</div>{!loading&&projects.length>0&&!projects.some(p=>p.name.toLowerCase().includes(query.toLowerCase()))&&<p className="library-no-results">No projects match this search.</p>}{!loading&&!projects.length&&<div className="library-empty"><FolderOpen size={35}/><h2>Create your first project</h2><p>For example, Person detection or Mobile detection. Add videos inside it.</p><Button onClick={onNewProject}><Plus size={16}/>New project</Button></div>}</>}
        {selectedProject&&<>
        <div className="flex flex-wrap gap-2 mb-5"><Button size="sm" variant="outline" onClick={()=>setLab('bench')}><ChartNoAxesCombined size={15}/>Feature Benchmark</Button><Button size="sm" variant="outline" onClick={()=>setLab('data')}><Database size={15}/>Dataset Builder</Button></div>
        {cacheNotice&&<p role="status" className="mb-4 text-sm text-muted-foreground">{cacheNotice}</p>}
        {onOpenSession && <section aria-labelledby="camera-sessions-heading" className="mb-7">
          <div className="mb-3 flex items-center justify-between gap-3"><h2 id="camera-sessions-heading" className="text-sm font-medium">Camera sessions</h2><span className="text-xs text-muted-foreground">Linked recordings with shared identities</span></div>
          {sessionsLoading ? <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground"><LoaderCircle size={16} className="animate-spin"/>Loading camera sessions…</p> : sessionsError ? <p role="alert" className="error">{sessionsError} <Button variant="ghost" size="sm" onClick={() => setSessionsRefresh(value => value + 1)}>Retry</Button></p> : <div className="video-table-panel">
            <Table className="video-library-table" aria-label="Camera sessions">
              <TableHeader><TableRow><TableHead scope="col" className="h-10">Session</TableHead><TableHead scope="col" className="h-10">Cameras</TableHead><TableHead scope="col" className="h-10">Last updated</TableHead><TableHead scope="col" className="h-10 text-right">Actions</TableHead></TableRow></TableHeader>
              <TableBody>{sessions.filter(session => session.project_id === selectedProject).map(session => <TableRow key={session.id} data-testid={'session-row-' + session.id}>
                <TableCell className="py-2.5"><div className="video-table-name"><LayoutGrid size={18} aria-hidden="true"/><div><strong title={session.name}>{session.name}</strong><small>{session.cameras.map(camera => camera.name).join(' · ') || 'No recordings remaining'}</small></div></div></TableCell>
                <TableCell className="py-2.5"><span className="text-sm tabular-nums">{session.cameras.length}</span>{session.cameras.length < 2 && <span className="ml-2 text-xs text-muted-foreground">Needs cameras</span>}</TableCell>
                <TableCell className="py-2.5"><VideoTimestamp value={session.updated_at}/></TableCell>
                <TableCell className="py-2.5"><div className="video-table-actions"><Button variant="outline" size="sm" disabled={!!busy} data-testid={'open-session-' + session.id} aria-label={'Open camera session ' + session.name} onClick={() => {
                  setBusy(session.id); setError('');
                  void onOpenSession(session).catch(error => {setError(message(error)); setBusy('');});
                }}>{busy === session.id ? <LoaderCircle className="animate-spin"/> : <LayoutGrid/>}{busy === session.id ? 'Opening…' : 'Open session'}</Button><Button variant="ghost" size="icon-sm" disabled={!!busy} aria-label={'Delete camera session '+session.name} title="Delete session" onClick={()=>{setError('');setDeletingSession(session)}}><Trash2 size={15}/></Button></div></TableCell>
              </TableRow>)}{!sessions.some(session => session.project_id === selectedProject) && <TableRow className="hover:bg-transparent"><TableCell colSpan={4} className="py-5 text-center text-sm text-muted-foreground">No camera sessions yet. Start new work and choose Multiple cameras to link recordings.</TableCell></TableRow>}</TableBody>
            </Table>
          </div>}
        </section>}
        {(loading || projectVideos.length > 0) && <><div className="library-controls"><label className="video-search"><Search size={17}/><Input aria-label="Search videos" placeholder="Search your videos…" value={query} onChange={e => setQuery(e.target.value)}/></label><div className="library-filters" aria-label="Filter videos">{([['all', 'All videos'], ['progress', 'In progress'], ['finished', 'Finished']] as const).map(([value, label]) => <Button variant="ghost" size="sm" className="aria-pressed:bg-accent" key={value} type="button" aria-pressed={filter === value} onClick={() => setFilter(value)}>{label}</Button>)}</div></div><p className="library-count">{projectVideos.length} {projectVideos.length === 1 ? 'video' : 'videos'}{finished > 0 && ` · ${finished} finished`}</p></>}
        {!!projectVideos.length&&<div className="mb-3 flex flex-wrap items-center justify-between gap-2"><p className="text-xs text-muted-foreground">Frame storage contains temporary decoded images. Clearing it keeps your videos and annotations.</p><div className="flex gap-2"><Button variant="ghost" size="sm" disabled={!!busy} onClick={()=>setCacheRefresh(value=>value+1)}>Refresh storage</Button><Button variant="outline" size="sm" disabled={!cacheSelection.length||!!busy} onClick={()=>{setError('');setClearingCache(true)}}><HardDrive size={14}/>Clear selected frame storage{cacheSelection.length?` (${cacheSelection.length})`:''}</Button></div></div>}
        {loading ? <p role="status" className="flex items-center gap-2"><LoaderCircle size={16} className="animate-spin"/>Loading your videos…</p> : projectVideos.length > 0 && <div className="video-table-panel">
          <Table className="video-library-table" aria-label="Project videos">
            <TableHeader><TableRow>
              <TableHead scope="col" className="h-10 video-table-name-heading">Video</TableHead>
              <TableHead scope="col" className="h-10">Status</TableHead>
              <TableHead scope="col" className="h-10">Frame storage</TableHead>
              <TableHead scope="col" className="h-10">Created</TableHead>
              <TableHead scope="col" className="h-10">Last updated</TableHead>
              <TableHead scope="col" className="h-10 text-right">Actions</TableHead>
            </TableRow></TableHeader>
            <TableBody>{shown.map(video => {
              const isResume = resume?.video.id === video.id;
              const preparing = video.status !== 'ready' && video.status !== 'failed';
              const status = video.status === 'failed' ? 'Needs attention' : preparing ? 'Preparing…' : video.finished ? 'Finished' : 'In progress';
              return <TableRow key={video.id} data-testid={'video-row-' + video.id}>
                <TableCell className="py-2.5 video-table-name-cell"><div className="video-table-name">
                  <FileVideo2 size={18} aria-hidden="true"/>
                  <div><strong title={video.name}>{video.name}</strong><small>{video.frame_count.toLocaleString()} frames{isResume && <span className="video-table-saved-position"> · Saved at frame {resume.frame}</span>}</small></div>
                </div></TableCell>
                <TableCell className="py-2.5"><Badge variant={video.status === 'failed' ? 'destructive' : video.finished ? 'secondary' : 'outline'} className="video-table-status">{preparing ? <LoaderCircle className="animate-spin"/> : video.finished ? <CheckCircle2/> : null}{status}</Badge></TableCell>
                <TableCell className="py-2.5"><div className="flex items-center gap-2"><input type="checkbox" className="size-4 accent-primary" aria-label={'Select frame storage for '+video.name} disabled={!!busy||!frameCaches[video.id]?.can_clear} checked={cacheSelection.includes(video.id)} onChange={event=>setCacheSelection(current=>event.target.checked?[...current,video.id]:current.filter(id=>id!==video.id))}/><div className="text-sm tabular-nums">{frameCaches[video.id]?storageSize(frameCaches[video.id].bytes):'—'}<small className="block text-xs text-muted-foreground">{frameCaches[video.id]?.active?'Open in workspace':frameCaches[video.id]?.state==='cleared'?'Prepared on next open':frameCaches[video.id]?.state==='rebuilding'?'Preparing frames…':''}</small></div></div></TableCell>
                <TableCell className="py-2.5"><VideoTimestamp value={video.created_at}/></TableCell>
                <TableCell className="py-2.5"><VideoTimestamp value={video.updated_at}/></TableCell>
                <TableCell className="py-2.5"><div className="video-table-actions">
                  <Button variant="outline" size="sm" data-testid={'open-video-' + video.id} aria-label={(isResume ? 'Resume video ' : 'Open video ') + video.name} disabled={!!busy} onClick={() => openVideo(video)}>
                    {busy === video.id && !deleting ? <LoaderCircle className="animate-spin"/> : <Play/>}<span data-testid={isResume ? 'resume-video-' + video.id : undefined}>{busy === video.id && !deleting ? 'Opening…' : isResume ? 'Resume' : 'Open'}</span>
                  </Button>
                  <Button variant="ghost" size="icon-sm" aria-label={'Delete video ' + video.name} title="Delete video" data-testid={'delete-video-' + video.id} disabled={!!busy} onClick={() => {setError(''); setDeleting(video);}}><Trash2/></Button>
                </div></TableCell>
              </TableRow>;
            })}
            {!shown.length && <TableRow className="hover:bg-transparent"><TableCell colSpan={6} className="py-9 text-center"><p className="mb-3 text-muted-foreground">No videos match this search.</p><Button variant="outline" size="sm" onClick={() => {setQuery(''); setFilter('all');}}>Clear filters</Button></TableCell></TableRow>}
            </TableBody>
          </Table>
        </div>}
        {!loading && !projectVideos.length && <div className="library-empty"><Upload size={35}/><h2>No videos in this project</h2><p>This project and its classes are kept when you delete a video. Add a new video to reuse them.</p><div className="empty-actions"><Button onClick={onNew}><Plus size={16}/>Add video</Button><Button variant="outline" size="sm" onClick={() => setGuide(true)}><BookOpen size={16}/>See the start guide</Button></div></div>}
        </>}
        <details className="restore-backup"><summary><FolderArchive size={16}/> Restore a backup</summary><p>Choose a project backup ZIP. You will also need the original videos on this computer.</p><Input aria-label="Restore backup" type="file" accept=".zip" disabled={!!restore && !['completed', 'failed'].includes(restore.status)} onChange={e => {
          const file = e.target.files?.[0]; if (!file) return;
          const data = new FormData(); data.append('file', file); setError('');
          void api<RestoreJob>('/imports/native', {method: 'POST', body: data}).then(setRestore).catch(e => setError(message(e)));
        }}/>{restore && <p role="status">{restore.status === 'completed' ? 'Backup restored. Your video is ready to open.' : restore.status === 'failed' ? restore.error || 'The backup could not be restored.' : 'Restoring your backup…'}</p>}{restore?.restored_project_id && <Button variant="outline" onClick={() => void api('/projects/' + restore.restored_project_id).then(project => {setProjects(rows=>[...rows.filter(p=>p.id!==project.id),project]);onSelectProject(project.id);return api<LibraryVideo[]>('/video-library').then(setVideos)}).catch(e => setError(message(e)))}>Open restored project<ArrowRight size={14}/></Button>}</details>
        <div className="library-note"><span><LockKeyhole size={12}/>Your videos and annotations stay on this computer.</span><span>Frameinsight {APP_VERSION}</span></div>
      </div>
      {deletingSession&&<Modal title="Delete camera session" busy={!!busy} onClose={()=>{if(!busy){setDeletingSession(null);setError('')}}}>
        <p>Delete <strong>{deletingSession.name}</strong>?</p>
        <p className="text-sm text-muted-foreground">This removes this session’s camera membership, sync settings, {deletingSession.people.length} shared people and {deletingSession.assignments.length} track assignments.</p>
        <p className="text-sm text-muted-foreground">Videos, local tracks and boxes, other camera sessions and downloaded exports are kept. The session itself cannot be restored with Undo.</p>
        {error&&<p role="alert" className="error">{error}</p>}
        <div className="flex justify-end gap-2"><Button variant="outline" disabled={!!busy} onClick={()=>{setDeletingSession(null);setError('')}}>Cancel</Button><Button variant="destructive" disabled={!!busy} onClick={()=>{
          const target=deletingSession;setBusy(target.id);setError('');
          void api(`/camera-sessions/${target.id}?revision=${target.revision}&confirmed=true`,{method:'DELETE'}).then(()=>{setSessions(rows=>rows.filter(row=>row.id!==target.id));setDeletingSession(null)}).catch(e=>{
            setError(message(e)+' Close this dialog and refresh the session list before trying again.');setSessionsRefresh(value=>value+1);
          }).finally(()=>setBusy(''));
        }}>{busy&&<LoaderCircle className="animate-spin"/>}Delete session</Button></div>
      </Modal>}
      {clearingCache&&<Modal title="Clear frame storage" busy={!!busy} onClose={()=>{if(!busy){setClearingCache(false);setError('')}}}>
        <p>Free up <strong>{storageSize(cacheSelection.reduce((bytes,id)=>bytes+(frameCaches[id]?.bytes||0),0))}</strong> from {cacheSelection.length} selected {cacheSelection.length===1?'video':'videos'}?</p>
        <p className="text-sm text-muted-foreground">Only temporary decoded frame images are removed. Source videos, tracks, boxes, IDs and editing history are kept. Opening these videos again will take time while their exact frames are prepared.</p>
        <p className="text-sm text-muted-foreground">Close these videos in every annotation tab first. Videos that are open or being processed cannot be cleared.</p>
        {error&&<p role="alert" className="error">{error}</p>}
        <div className="flex justify-end gap-2"><Button variant="outline" disabled={!!busy} onClick={()=>{setClearingCache(false);setError('')}}>Cancel</Button><Button disabled={!!busy||!cacheSelection.length} onClick={()=>void clearSelectedCache()}>{busy&&<LoaderCircle size={14} className="animate-spin"/>}Clear frame storage</Button></div>
      </Modal>}
      {deleting && <Modal title="Delete video" onClose={() => { if (!busy) { setDeleting(null); setError(''); } }} busy={!!busy}>
        <p><strong>{deleting.name}</strong></p><p>This removes the video, its annotations, and cached frames from this app. Your original video file and downloaded exports stay on your computer.</p><p>This cannot be undone. Keep a project backup if you need to edit this work later.</p>{error && <p role="alert" className="error">{error}</p>}<div className="button-row"><Button variant="outline" disabled={!!busy} onClick={() => { setDeleting(null); setError(''); }}>Cancel</Button><Button variant="destructive" disabled={!!busy} onClick={deleteVideo}>{busy && <LoaderCircle size={14} className="animate-spin"/>}Delete video and annotations</Button></div>
      </Modal>}
      {deletingProject && <Modal title="Delete project" busy={!!busy} onClose={cancelProjectDeletion}>
        <p className="text-sm">Delete <strong>{deletingProject.name}</strong>?</p>
        {deletingProject.loading ? <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground"><LoaderCircle className="size-4 animate-spin"/>Loading deletion details…</p> : deletingProject.project && <>
          <p className="text-sm text-muted-foreground">This permanently removes {Object.keys(deletingProject.project.videos).length} videos from this app, {Object.values(deletingProject.project.state.observations).reduce((count, row) => count + boxKeys(row).length, 0).toLocaleString()} annotation boxes, all tracks, classes, camera sessions and saved history in this project.</p>
          <p className="text-sm text-muted-foreground">Your original source video files and previously downloaded exports stay on your computer. App-managed video copies and cached frames are removed. This cannot be undone.</p>
          <label className="flex flex-col gap-2 text-sm font-medium">Type the project name to confirm<Input aria-label="Confirm project name" value={confirmProjectName} disabled={!!busy || deletingProject.conflict} onChange={event => setConfirmProjectName(event.target.value)} autoComplete="off"/></label>
        </>}
        {deletingProject.error && <p role="alert" className="text-sm text-destructive">{deletingProject.error}</p>}
        <div className="flex flex-wrap justify-end gap-2">
          <Button variant="outline" disabled={!!busy} onClick={cancelProjectDeletion}>Cancel</Button>
          {(deletingProject.conflict || (!deletingProject.loading && !deletingProject.project)) && <Button variant="outline" disabled={!!busy} onClick={()=>void prepareProjectDeletion(deletingProject)}>Reload deletion details</Button>}
          <Button variant="destructive" disabled={!!busy || deletingProject.loading || !deletingProject.project || deletingProject.conflict || confirmProjectName !== deletingProject.name} onClick={()=>void deleteProject()}>{busy && <LoaderCircle className="animate-spin"/>}Delete project and annotations</Button>
        </div>
      </Modal>}
      {guide && <Modal title="Your first annotation" onClose={() => setGuide(false)}><Onboarding onDone={() => setGuide(false)}/></Modal>}
    </main>
  );
}

export function NewProject({onCreated,onBusy}:{onCreated:(id:string)=>void;onBusy:(busy:boolean)=>void}) {
 const [types,setTypes]=useState<ObjectType[]>([]);
 const [name,setName]=useState(''),[classes,setClasses]=useState('Person'),[error,setError]=useState(''),[busy,setBusy]=useState(false);
 return <form onSubmit={async e=>{e.preventDefault();setError('');setBusy(true);onBusy(true);try{const names=classes.split('\n').map(c=>c.trim()).filter(Boolean);if(!name.trim()||!names.length)throw new Error('Enter a project name and at least one class.');const p=await post('/projects',{name:name.trim(),classes:names,object_types:types});onCreated(p.id);}catch(e){setError(message(e))}finally{setBusy(false);onBusy(false)}}}>
 <label>Project name<Input autoFocus required maxLength={150} placeholder="Person detection" value={name} onChange={e=>setName(e.target.value)}/></label>
 <label>Class names — one per line<Textarea aria-label="Project classes" rows={4} required value={classes} onChange={e=>setClasses(e.target.value)}/></label><p className="form-help">All videos in this project use these classes, in this order. You can add more later.</p><AttributeBuilder value={types} onChange={setTypes} disabled={busy}/>{error&&<p role="alert" className="error">{error}</p>}<Button type="submit" className="primary" disabled={busy}>Create project</Button></form>;
}

export function NewVideo({projectId,onCreated,onBusy}:{projectId:string;onCreated:(p:string,v:string)=>Promise<void>;onBusy:(busy:boolean)=>void}){
 const [error,setError]=useState(''),[busy,setBusy]=useState(false),[path,setPath]=useState('');
 async function upload(file?:File){if(busy)return;setBusy(true);onBusy(true);setError('');try{let result;if(file){const data=new FormData();data.append('file',file);result=await api(`/projects/${projectId}/videos`,{method:'POST',body:data});}else result=await post(`/projects/${projectId}/videos/local`,{path:path.trim()});await onCreated(projectId,result.video_id);}catch(e){setError(message(e))}finally{setBusy(false);onBusy(false)}}
 return <div className="new-video"><p>Add a video to this project. After it is prepared, use <strong>Import annotations</strong> to load YOLO or MOT labels.</p>{error&&<p role="alert" className="error">{error}</p>}<label className="upload-box"><Upload size={28}/><strong>{busy?'Preparing video…':'Choose a video'}</strong><span>MP4, MOV, AVI, MKV or WebM</span><Input aria-label="Upload video" type="file" accept=".mp4,.mov,.avi,.mkv,.webm,.m4v" disabled={busy} onChange={e=>{const file=e.target.files?.[0];if(file)void upload(file)}}/></label><details><summary>Or use a video path on this computer</summary><form onSubmit={e=>{e.preventDefault();void upload()}}><label>Video path<Input aria-label="Video path" required value={path} onChange={e=>setPath(e.target.value)} placeholder="/home/name/Videos/recording.mp4"/></label><Button disabled={busy||!path.trim()}>Add video from path</Button></form></details></div>;
}
