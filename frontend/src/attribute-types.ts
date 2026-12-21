export type FieldKind = 'single' | 'multi' | 'boolean' | 'color' | 'range' | 'number' | 'text';
export type FieldScope = 'track' | 'range' | 'frame';
export type AttributeOption = { id: string; label: string; color?: string; min?: number; max?: number };
export type AttributeField = {
  id: string;
  name: string;
  kind: FieldKind;
  scope: FieldScope;
  required: boolean;
  options: AttributeOption[];
  when?: { field: string; equals: string };
};
export type ObjectType = { id: string; name: string; fields: AttributeField[] };
export type Answer = { value: string | string[] | number } | { status: 'unknown' | 'na' };
export type TrackAttributes = Record<
  string,
  { answer: Answer } | { changes: { frame: number; answer: Answer | null }[] }
>;
