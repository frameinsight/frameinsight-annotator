import { useState } from 'react';
import { ChevronDown, Plus, Trash2, X } from 'lucide-react';
import { Button } from './components/ui/button';
import { Input } from './components/ui/input';
import { NativeSelect } from './components/ui/native-select';
import { Checkbox } from './components/ui/checkbox';
import type { AttributeField, AttributeOption, FieldKind, FieldScope, ObjectType } from './attribute-types';
import { uuid } from './types';
import './attributes.css';

const kinds: Record<FieldKind, string> = {
  single: 'Single choice',
  multi: 'Multiple choice',
  boolean: 'Yes / No',
  color: 'Color',
  range: 'Numeric ranges',
  number: 'Number',
  text: 'Text',
};
export const scopes: Record<FieldScope, string> = {
  track: 'Entire track',
  range: 'From this frame',
  frame: 'This frame only',
};
const timed = Object.keys(scopes);
const choices = ['single', 'multi', 'color', 'range'];
function option(kind: FieldKind, label = ''): AttributeOption {
  return { id: uuid(), label, ...(kind === 'color' ? { color: '#38bdf8' } : {}) };
}
function field(kind: FieldKind, name = '', scope: FieldScope = 'track'): AttributeField {
  return { id: uuid(), name, kind, scope, required: false, options: choices.includes(kind) ? [option(kind)] : [] };
}
// Built-in IDs stay identical when two annotators independently start
// projects from the same template. User-defined options receive UUIDs.
export function personTemplate(): ObjectType {
  const colors = { Black: '#121212', White: '#ffffff', Blue: '#38bdf8', Red: '#ef4444', Other: '#a8a29e' };
  return {
    id: 'person',
    name: 'Person',
    fields: [
      { id: 'wearing_cap', kind: 'boolean', name: 'Wearing cap', scope: 'range', required: false, options: [] },
      {
        id: 'cap_color',
        kind: 'color',
        name: 'Cap color',
        scope: 'range',
        required: false,
        when: { field: 'wearing_cap', equals: 'yes' },
        options: Object.entries(colors).map(([label, color]) => ({ id: label.toLowerCase(), label, color })),
      },
      {
        id: 'apparent_age',
        kind: 'range',
        name: 'Apparent age group',
        scope: 'track',
        required: false,
        options: [0, 11, 18, 30, 40, 50, 60].map((min, i, all) => {
          const max = all[i + 1] - 1;
          return {
            id: 'age_' + min,
            label: all[i + 1] ? min + '–' + max : min + '+',
            min,
            ...(all[i + 1] ? { max } : {}),
          };
        }),
      },
      {
        id: 'verified_gender',
        kind: 'single',
        name: 'Verified gender',
        scope: 'track',
        required: false,
        options: ['Male', 'Female', 'Nonbinary', 'Other'].map((label) => ({ id: label.toLowerCase(), label })),
      },
    ],
  };
}

function EditField({
  item,
  earlier,
  update,
  remove,
}: {
  item: AttributeField;
  earlier: AttributeField[];
  update: (patch: Partial<AttributeField>) => void;
  remove: () => void;
}) {
  const [expanded, setExpanded] = useState(!item.name);
  const { kind, scope, options, when } = item;
  const parents = earlier.filter(
    (f) =>
      ['single', 'boolean', 'color', 'range'].includes(f.kind) && timed.indexOf(f.scope) <= timed.indexOf(scope),
  );
  const parent = parents.find((f) => f.id === when?.field);
  function edit(id: string, patch: Partial<AttributeOption>) {
    update({ options: options.map((o) => (o.id === id ? { ...o, ...patch } : o)) });
  }
  return (
    <details className="attr-field" open={expanded} onToggle={(e) => setExpanded(e.currentTarget.open)}>
      <summary>
        <ChevronDown size={14} />
        <strong>
          {item.name || 'New attribute'}
          {item.required ? ' *' : ''}
        </strong>
        <small>{kinds[kind]}</small>
      </summary>
      <div className="attr-stack">
        <Input
          aria-label="Attribute name"
          placeholder="Attribute name"
          maxLength={80}
          value={item.name}
          onChange={(e) => update({ name: e.target.value })}
        />
        <div className="attr-columns">
          <NativeSelect
            aria-label="Answer type"
            value={kind}
            onChange={(e) => {
              const k = e.target.value as FieldKind;
              update({ kind: k, options: field(k).options });
            }}
          >
            {Object.entries(kinds).map(([id, label]) => (
              <option key={id} value={id}>
                {label}
              </option>
            ))}
          </NativeSelect>
          <NativeSelect
            aria-label="Apply answer to"
            value={scope}
            onChange={(e) => update({ scope: e.target.value as FieldScope, when: undefined })}
          >
            {Object.entries(scopes).map(([id, label]) => (
              <option key={id} value={id}>
                {label}
              </option>
            ))}
          </NativeSelect>
        </div>
        {choices.includes(kind) && (
          <>
            {kind === 'range' && (
              <p>Enter inclusive whole numbers. Leave the last maximum empty for an open range.</p>
            )}
            {options.map((o, i) => (
              <div key={o.id} className="attr-line">
                {kind === 'color' && (
                  <input
                    aria-label={'Color ' + (i + 1)}
                    type="color"
                    value={o.color}
                    onChange={(e) => edit(o.id, { color: e.target.value })}
                  />
                )}
                <Input
                  aria-label={'Option ' + (i + 1)}
                  maxLength={80}
                  placeholder="Option name"
                  value={o.label}
                  onChange={(e) => edit(o.id, { label: e.target.value })}
                />
                {kind === 'range' &&
                  (['min', 'max'] as const).map((bound) => (
                    <Input
                      key={bound}
                      type="number"
                      step="1"
                      aria-label={bound + ' ' + (i + 1)}
                      placeholder={bound}
                      value={o[bound] ?? ''}
                      onChange={(e) =>
                        edit(o.id, { [bound]: e.target.value === '' ? undefined : e.target.valueAsNumber })
                      }
                    />
                  ))}
                <Button
                  type="button"
                  size="icon-xs"
                  variant="ghost"
                  aria-label={'Remove option ' + (i + 1)}
                  onClick={() => update({ options: options.filter((x) => x.id !== o.id) })}
                >
                  <X />
                </Button>
              </div>
            ))}
            <Button
              type="button"
              size="xs"
              variant="outline"
              disabled={options.length >= 100}
              onClick={() => update({ options: [...options, option(kind)] })}
            >
              <Plus />
              Add option
            </Button>
          </>
        )}
        {(parents.length > 0 || when) && (
          <div className="attr-columns">
            <NativeSelect
              aria-label="Show when"
              value={when?.field || ''}
              onChange={(e) => {
                const p = parents.find((f) => f.id === e.target.value);
                update({
                  when: p
                    ? { field: p.id, equals: p.kind === 'boolean' ? 'yes' : p.options[0]?.id || '' }
                    : undefined,
                });
              }}
            >
              <option value="">Always show</option>
              {parents.map((f) => (
                <option key={f.id} value={f.id}>
                  If {f.name}
                </option>
              ))}
            </NativeSelect>
            {parent && when && (
              <NativeSelect
                aria-label="Condition value"
                value={when.equals}
                onChange={(e) => update({ when: { ...when, equals: e.target.value } })}
              >
                {(parent.kind === 'boolean'
                  ? [
                      { id: 'yes', label: 'Yes' },
                      { id: 'no', label: 'No' },
                    ]
                  : parent.options
                ).map((o) => (
                  <option key={o.id} value={o.id}>
                    {o.label}
                  </option>
                ))}
              </NativeSelect>
            )}
          </div>
        )}
        <div className="attr-line">
          <label className="attr-required">
            <Checkbox checked={item.required} onCheckedChange={(v) => update({ required: v === true })} /> Required
            before export
          </label>
          <Button type="button" variant="ghost" size="icon-xs" aria-label="Remove attribute" onClick={remove}>
            <Trash2 />
          </Button>
        </div>
      </div>
    </details>
  );
}

export function AttributeBuilder({
  value,
  onChange,
  disabled,
}: {
  value: ObjectType[];
  onChange: (v: ObjectType[]) => void;
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  function update(obj: ObjectType) {
    onChange(value.map((t) => (t.id === obj.id ? obj : t)));
  }
  return (
    <fieldset className="attr-builder" disabled={disabled}>
      <Button
        type="button"
        className="w-full justify-between"
        variant="outline"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        Object types & attributes {value.length || '· Optional'}
        <ChevronDown />
      </Button>
      {open && (
        <div className="attr-stack">
          <p>
            Define what a track represents. Box classes stay available to every type. Each track in this project
            will need a type.
          </p>
          {value.map((t) => (
            <section key={t.id} className="attr-type attr-stack">
              <div className="attr-line">
                <Input
                  aria-label="Object type name"
                  value={t.name}
                  placeholder="e.g. Vehicle"
                  maxLength={80}
                  onChange={(e) => update({ ...t, name: e.target.value })}
                />
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  aria-label="Remove object type"
                  onClick={() => onChange(value.filter((o) => o.id !== t.id))}
                >
                  <Trash2 />
                </Button>
              </div>
              {t.fields.map((f, i) => (
                <EditField
                  key={f.id}
                  item={f}
                  earlier={t.fields.slice(0, i)}
                  update={(patch) =>
                    update({ ...t, fields: t.fields.map((x) => (x.id === f.id ? { ...x, ...patch } : x)) })
                  }
                  remove={() => update({ ...t, fields: t.fields.filter((x) => x.id !== f.id) })}
                />
              ))}
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={t.fields.length >= 100}
                onClick={() => update({ ...t, fields: [...t.fields, field('single')] })}
              >
                <Plus />
                Add attribute
              </Button>
            </section>
          ))}
          <div className="attr-line">
            <Button
              type="button"
              size="sm"
              variant="secondary"
              disabled={value.length >= 100}
              onClick={() => onChange([...value, { id: uuid(), name: '', fields: [] }])}
            >
              <Plus />
              Add object type
            </Button>
            {!value.length && (
              <Button type="button" size="sm" variant="outline" onClick={() => onChange([personTemplate()])}>
                Use person template
              </Button>
            )}
          </div>
          {!value.length && (
            <p>The person template includes cap, cap color, apparent age ranges and verified gender.</p>
          )}
        </div>
      )}
    </fieldset>
  );
}
