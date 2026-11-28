import type { FormId, FormValues } from '../../types';

export type FieldKind = 'text' | 'email' | 'password' | 'url' | 'checkbox';

export interface Field {
  key: string;
  label: string;
  kind: FieldKind;
  required?: boolean;
}

export interface Layout {
  id: FormId;
  title: string;
  className: string;
  fields: Field[];
  /** ラジオグループを持つのは Using the grid フォームのみ。 */
  radios?: { key: string; legend: string; options: string[] };
  submit: string;
}

/** 最初に見つかった入力エラー文言（alert のアクセシブル名）を返す。問題なければ null。 */
export function validate(layout: Layout, values: FormValues): string | null {
  for (const field of layout.fields) {
    const value = values[field.key];
    if (field.required && typeof value === 'string' && !value) return `${field.label} is required`;
    if (field.kind === 'email' && typeof value === 'string' && value && !value.includes('@')) return 'Email must contain @';
    if (field.kind === 'password' && typeof value === 'string' && value && value.length < 8) {
      return 'Password must be at least 8 characters';
    }
  }
  return null;
}
