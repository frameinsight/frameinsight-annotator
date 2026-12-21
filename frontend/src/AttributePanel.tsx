import { useState } from 'react';
import { ArrowRight, Check, Diamond, Undo2 } from 'lucide-react';
import { Input } from './components/ui/input';
import { Button } from './components/ui/button';
import { NativeSelect } from './components/ui/native-select';
import { scopes } from './AttributeBuilder';
import { nextIncomplete, visibleFields, writeAnswer } from './attributes';
import type { Answer, AttributeField } from './attribute-types';
import { useStore } from './store';

function AnswerInput({
  field,
  answer,
  save,
}: {
  field: AttributeField;
  answer: Answer | null;
  save: (a: Answer | null) => void;
}) {
  const value = answer && 'value' in answer ? answer.value : undefined;
  const [draft, setDraft] = useState(String(value ?? ''));
  if (field.kind === 'number' || field.kind === 'text') {
    const number = field.kind === 'number';
    function commit() {
      const text = draft.trim();
      if (number && (!Number.isFinite(Number(text)) || Math.abs(Number(text)) > Number.MAX_SAFE_INTEGER)) {
        setDraft(String(value ?? ''));
        useStore.getState().toast('Enter a smaller, finite number.');
        return;
      }
      if (text !== String(value ?? '')) save(text ? { value: number ? Number(text) : text } : null);
    }
    return (
      <Input
        aria-label={field.name}
        type={number ? 'number' : 'text'}
        step="any"
        value={draft}
        maxLength={2000}
        placeholder="Enter an answer"
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') e.currentTarget.blur();
        }}
        onBlur={commit}
      />
    );
  }
  const options =
    field.kind === 'boolean'
      ? [
          { id: 'yes', label: 'Yes' },
          { id: 'no', label: 'No' },
        ]
      : field.options;
  const selected = Array.isArray(value) ? value : [];
  return (
    <div className="attr-pills">
      {options.map((o) => {
        const active = value === o.id || selected.includes(o.id);
        return (
          <Button
            key={o.id}
            size="xs"
            variant={active ? 'default' : 'outline'}
            aria-pressed={active}
            onClick={() => {
              if (field.kind !== 'multi') {
                save({ value: o.id });
                return;
              }
              const next = active ? selected.filter((id) => id !== o.id) : [...selected, o.id];
              save(next.length ? { value: next } : null);
            }}
          >
            {'color' in o && o.color && <i style={{ background: o.color }} />}
            {active && <Check />}
            {o.label}
          </Button>
        );
      })}
    </div>
  );
}

export function AttributePanel({
  pause,
  onJump,
}: {
  pause: () => void;
  onJump?: (id: string, frame: number) => void;
}) {
  const s = useStore(),
    { project, activeId, frame, videoId } = s;
  const [pending, setPending] = useState('');
  if (!project) return null;
  const types = project.state.object_types || {};
  const track = project.state.identities[activeId];
  const obj = types[track?.object_type_id || ''];
  const values = track?.attributes || {};
  const rows = obj ? visibleFields(obj, values, frame) : [];
  const points = [
    ...new Set(Object.values(values).flatMap((v) => ('changes' in v ? v.changes.map((p) => p.frame) : []))),
  ].sort((a, b) => a - b);
  function changeType(id: string) {
    pause();
    if (
      s.commit(
        'Set object type',
        (d) => {
          const item = d.identities[activeId];
          item.object_type_id = id;
          delete item.attributes;
        },
        true,
      )
    )
      setPending('');
  }
  function save(field: AttributeField, answer: Answer | null, removePoint = false) {
    pause();
    s.commit(
      'Edit ' + field.name,
      (d) => {
        const item = d.identities[activeId];
        item.attributes ??= {};
        writeAnswer(item.attributes, field, frame, answer, removePoint);
      },
      true,
    );
  }
  return (
    <div className="attr-panel" onPointerDownCapture={pause}>
      <div className="attr-body attr-stack">
        {!track ? (
          <p>Select a track or press N to start one.</p>
        ) : (
          <>
            <div className="attr-line">
              <strong>Track {track.person_id}</strong>
              <small>Frame {frame}</small>
            </div>
            <NativeSelect
              aria-label="Object type"
              value={track.object_type_id || ''}
              onChange={(e) => {
                const id = e.target.value;
                if (id && id !== track.object_type_id)
                  Object.keys(values).length ? setPending(id) : changeType(id);
              }}
            >
              <option value="" disabled>
                Choose object type
              </option>
              {Object.values(types).map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}
                </option>
              ))}
            </NativeSelect>
            {pending && types[pending] && (
              <div className="attr-stack attr-type">
                <p>Changing to {types[pending].name} clears all answers on this track. Boxes stay in place.</p>
                <div className="attr-line">
                  <Button variant="outline" size="xs" onClick={() => setPending('')}>
                    Cancel
                  </Button>
                  <Button size="xs" onClick={() => changeType(pending)}>
                    Change type
                  </Button>
                </div>
              </div>
            )}
            {obj && (
              <p>
                {rows.filter((r) => r.answer).length} of {rows.length} answered on this frame · * Required
              </p>
            )}
            {points.length > 0 && (
              <div className="attr-changes">
                <small>Attribute changes</small>
                <div>
                  {points.map((n) => (
                    <Button
                      key={n}
                      size="xs"
                      variant={frame === n ? 'secondary' : 'ghost'}
                      aria-label={'Go to attribute change ' + n}
                      onClick={() => (onJump ? onJump(activeId, n) : s.navigate(n))}
                    >
                      <Diamond />
                      {n}
                    </Button>
                  ))}
                </div>
              </div>
            )}
            {rows.map(({ field, answer }) => {
              const entry = values[field.id],
                atPoint = entry && 'changes' in entry && entry.changes.some((p) => p.frame === frame);
              return (
                <section className="attr-question" key={field.id} aria-label={field.name}>
                  <div className="attr-line">
                    <strong>
                      {field.name}
                      {field.required ? ' *' : ''}
                    </strong>
                    {field.scope === 'range' && atPoint && (
                      <Button
                        size="icon-xs"
                        variant="ghost"
                        title="Remove change and use earlier value"
                        aria-label={'Remove change for ' + field.name}
                        onClick={() => save(field, null, true)}
                      >
                        <Undo2 />
                      </Button>
                    )}
                  </div>
                  <small>
                    {scopes[field.scope]}
                    {field.scope === 'range' ? ' until next change' : ''}
                  </small>
                  <AnswerInput
                    key={frame + JSON.stringify(answer)}
                    field={field}
                    answer={answer}
                    save={(a) => save(field, a)}
                  />
                  <div className="attr-pills attr-special">
                    {(['unknown', 'na'] as const).map((status) => {
                      const active = !!answer && 'status' in answer && answer.status === status;
                      return (
                        <Button
                          size="xs"
                          key={status}
                          variant={active ? 'secondary' : 'ghost'}
                          aria-pressed={active}
                          onClick={() => save(field, { status })}
                        >
                          {active && <Check />}
                          {status === 'unknown' ? 'Unknown' : 'N/A'}
                        </Button>
                      );
                    })}
                    {answer && (
                      <Button size="xs" variant="ghost" onClick={() => save(field, null)}>
                        Clear
                      </Button>
                    )}
                  </div>
                </section>
              );
            })}
          </>
        )}
      </div>
      <div className="people-bottom">
        <Button
          variant="outline"
          size="sm"
          onClick={() => {
            pause();
            const next = nextIncomplete(project, videoId, activeId, frame);
            if (!next) {
              s.toast('All required attributes are answered.');
              return;
            }
            if (s.hiddenIds[next.id]) s.togglePersonVisibility(next.id);
            if (onJump) onJump(next.id, next.frame);
            else {
              s.selectPerson(next.id);
              s.navigate(next.frame);
            }
          }}
        >
          Next incomplete <ArrowRight />
        </Button>
      </div>
    </div>
  );
}
