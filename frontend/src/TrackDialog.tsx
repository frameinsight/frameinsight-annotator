import { useEffect, useMemo, useState } from 'react';
import { Merge, Scissors } from 'lucide-react';
import { api } from './api';
import { Button } from './components/ui/button';
import { Input } from './components/ui/input';
import { NativeSelect } from './components/ui/native-select';
import type { CameraSession } from './multicam';
import { useStore } from './store';
import { planTrackEdit } from './track-operations';
import { boxKeys, type Identity, type Project } from './types';

function label(p: Identity) {
  return p.person_id ? 'Track ' + p.person_id : p.name;
}
function frames(n: number) {
  return n.toLocaleString() + (n === 1 ? ' frame' : ' frames');
}

type Props = {
  project: Project;
  video: string;
  track: string;
  frame: number;
  split: boolean;
  flush: () => Promise<void>;
  close: (id?: string) => void;
};

export function TrackDialog({ project, video, track, frame, split, flush, close }: Props) {
  const d = project.state;
  const options = useMemo(() => {
    const spans = new Map<string, { first: number; last: number }>();
    for (const o of Object.values(d.observations)) {
      if (o.video_id !== video || o.identity_uuid === track || !boxKeys(o).length) continue;
      const span = spans.get(o.identity_uuid);
      spans.set(o.identity_uuid, {
        first: Math.min(span?.first ?? Infinity, o.frame_index),
        last: Math.max(span?.last ?? -Infinity, o.frame_index),
      });
    }
    return [...spans]
      .map(([id, span]) => ({ p: d.identities[id], ...span }))
      .sort((a, b) => (a.p.person_id ?? Infinity) - (b.p.person_id ?? Infinity));
  }, [d, video, track]);
  const [other, setOther] = useState(options.length === 1 ? options[0].p.id : '');
  const [cut, setCut] = useState(String(frame));
  const [sessions, setSessions] = useState<CameraSession[] | null>(null);
  const [failure, setFailure] = useState('');
  const [prepare] = useState(() => flush);
  useEffect(() => {
    if (split) return;
    let canceled = false;
    void prepare()
      .then(() => api<CameraSession[]>('/projects/' + project.id + '/camera-sessions'))
      .then((items) => {
        if (!canceled) setSessions(items);
      })
      .catch(() => {
        if (!canceled) setFailure('Could not check camera links. Close this window and try again after saving.');
      });
    return () => {
      canceled = true;
    };
  }, [prepare, project.id, split]);
  const { plan, problem } = useMemo(() => {
    if (!split && (!other || !sessions)) return {};
    try {
      return {
        plan: planTrackEdit(
          d,
          video,
          track,
          split ? { split: Number(cut) } : { merge: other, sessions: sessions! },
          Object.values(project.class_colors || {}),
        ),
      };
    } catch (error) {
      return { problem: error instanceof Error ? error.message : String(error) };
    }
  }, [d, video, track, split, cut, other, sessions, project.class_colors]);
  const selected = d.identities[track];
  if (!selected) return <p role="alert">This track is no longer available.</p>;
  function confirm() {
    if (!plan) return;
    const s = useStore.getState();
    if (s.project?.state !== d || s.videoId !== video) {
      setFailure('This video changed. Reopen the dialog and try again.');
      return;
    }
    if (!s.commit(split ? 'Split track at frame ' + cut : 'Merge tracks', plan.apply)) {
      setFailure(useStore.getState().notice || 'Could not save this change.');
      return;
    }
    const next = split && frame < Number(cut) ? track : plan.selected;
    useStore.getState().selectPerson(next);
    close(next);
    s.toast(
      split
        ? 'Created Track ' + plan.number + '. Ctrl+Z to undo.'
        : 'Merged into ' + label(selected) + '. Ctrl+Z to undo.',
    );
  }
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        confirm();
      }}
    >
      {split ? (
        <label>
          First frame of the new track
          <Input
            type="number"
            required
            min={1}
            max={project.videos[video].frame_count - 1}
            value={cut}
            onChange={(e) => {
              setCut(e.target.value);
              setFailure('');
            }}
          />
        </label>
      ) : (
        <>
          <p>
            Keep <strong>{label(selected)}</strong> and its ID in this video.
          </p>
          {options.length ? (
            <label>
              Track to merge into {label(selected)}
              <NativeSelect
                aria-label="Track to merge"
                value={other}
                onChange={(e) => {
                  setOther(e.target.value);
                  setFailure('');
                }}
              >
                <option value="" disabled>
                  Choose another track
                </option>
                {options.map(({ p, first, last }) => (
                  <option key={p.id} value={p.id}>
                    {label(p)} · {first === last ? 'Frame ' + first : 'Frames ' + first + '–' + last}
                  </option>
                ))}
              </NativeSelect>
            </label>
          ) : (
            <p className="muted">This video needs another track with boxes before you can merge.</p>
          )}
          {!sessions && !failure && <p role="status">Checking camera links…</p>}
        </>
      )}
      {plan && (
        <div aria-live="polite" className="rounded-xl border bg-muted/40 p-4 text-sm leading-6">
          {split ? (
            <>
              <strong>{label(selected)}</strong> keeps {frames(plan.remaining)} before frame {cut}.<br />
              <strong>Track {plan.number}</strong> gets {frames(plan.moved)} from frame {cut} onward.
            </>
          ) : (
            <>
              Move {frames(plan.moved)} from <strong>{label(d.identities[other])}</strong> into{' '}
              <strong>{label(selected)}</strong>. The combined track has boxes on {frames(plan.remaining)}. The
              other ID is removed.
            </>
          )}
        </div>
      )}
      {plan && (
        <p className="muted">
          {split
            ? 'All classes move together. Both tracks keep the object type and track answers. The new track starts without camera links.'
            : 'All classes and compatible answers are kept. Existing boxes take priority over hidden frames. Gaps stay empty.'}{' '}
          Ctrl+Z undoes this change.
        </p>
      )}
      {(problem || failure) && (
        <p role="alert" className="text-destructive">
          {problem || failure}
        </p>
      )}
      <div className="flex justify-end gap-2">
        <Button type="button" size="sm" variant="ghost" onClick={() => close()}>
          Cancel
        </Button>
        <Button size="sm" type="submit" disabled={!plan || !!failure}>
          {split ? (
            <>
              <Scissors />
              Split track
            </>
          ) : (
            <>
              <Merge />
              Merge tracks
            </>
          )}
        </Button>
      </div>
    </form>
  );
}
