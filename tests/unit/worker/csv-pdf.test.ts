import { describe, expect, it } from 'vitest';
import { contactsCsv } from '../../../worker/api/contacts';
import { simplePdf } from '../../../worker/pdf';
import type { Contact } from '../../../worker/types';

describe('contactsCsv', () => {
  it('writes the header and one line per contact, ending with a newline', () => {
    const contacts: Contact[] = [
      { id: 1, firstName: 'Ada', lastName: 'Lovelace', username: 'ada', email: 'ada@example.com', age: 36 },
      { id: 2, firstName: 'Alan', lastName: 'Turing', username: 'alan', email: 'alan@example.org', age: 41 },
    ];
    expect(contactsCsv(contacts)).toBe(
      'id,firstName,lastName,username,email,age\n1,Ada,Lovelace,ada,ada@example.com,36\n2,Alan,Turing,alan,alan@example.org,41\n',
    );
  });

  it('quotes fields with a quote, comma, CR or LF and doubles the quotes inside', () => {
    const contacts: Contact[] = [
      { id: 3, firstName: 'Grace "Amazing"', lastName: 'Hopper, Jr.', username: 'cr\rname', email: 'lf\nmail', age: 85 },
    ];
    expect(contactsCsv(contacts)).toBe(
      'id,firstName,lastName,username,email,age\n3,"Grace ""Amazing""","Hopper, Jr.","cr\rname","lf\nmail",85\n',
    );
  });
});

describe('simplePdf', () => {
  const textLines = (pdf: Uint8Array): string[] =>
    new TextDecoder().decode(pdf).split('\n').filter((line) => line.endsWith(') Tj'));

  it('writes each given line once, in order', () => {
    expect(textLines(simplePdf(['Invoice', 'Plan: Pro', '']))).toEqual(['(Invoice) Tj', '(Plan: Pro) Tj', '() Tj']);
  });

  it('escapes backslashes and parentheses', () => {
    expect(textLines(simplePdf(['a\\b (c)']))).toEqual(['(a\\\\b \\(c\\)) Tj']);
  });

  it('keeps printable ASCII from space to tilde and replaces other characters with ?', () => {
    expect(textLines(simplePdf(['Title', ' ~\x7f\x1f', 'Café\n']))).toEqual(['(Title) Tj', '( ~??) Tj', '(Caf??) Tj']);
  });

  /** 多くの PDF ライブラリは、壊れた相互参照テーブルを作り直して開き、不具合を隠す。そのため、依存を使わず厳密に読む。 */
  const readPdf = (pdf: Uint8Array) => {
    // 相互参照テーブルの位置はバイト数なので、1 バイトを 1 文字にする。
    const file = new TextDecoder('latin1').decode(pdf);
    const match = (source: string, pattern: RegExp): string[] => {
      const found = source.match(pattern);
      if (!found) throw new Error(`expected ${pattern} in ${JSON.stringify(source.slice(0, 80))}`);
      return found.slice(1);
    };

    match(file, /^%PDF-1\.[0-7]\n/);
    const [xref] = match(file, /\nstartxref\n(\d+)\n%%EOF\n$/);
    const [size, entries = '', trailer = ''] = match(
      file.slice(Number(xref)),
      /^xref\n0 (\d+)\n0000000000 65535 f \n((?:\d{10} 00000 n \n)*)trailer\n<<(.*)>>\nstartxref\n/,
    );
    const offsets = entries.match(/\d{10}/g) ?? [];
    expect(offsets).toHaveLength(Number(size) - 1);
    expect(match(trailer, /\/Size (\d+)/)).toEqual([size]);

    const follow = (source: string, key: string, type = ''): string => {
      const [id] = match(source, new RegExp(`/${key} \\[?(\\d+) 0 R\\b`));
      const [object = ''] = match(
        file.slice(Number(offsets[Number(id) - 1])),
        new RegExp(`^${id} 0 obj\\n(<<[^]*?)\\nendobj\\n`),
      );
      if (type) match(object, new RegExp(`/Type /${type}\\b.*>>$`));
      return object;
    };
    const pages = follow(follow(trailer, 'Root', 'Catalog'), 'Pages', 'Pages');
    match(pages, /\/Count 1\b/);
    const page = follow(pages, 'Kids', 'Page');
    const [left = NaN, bottom = NaN, right = NaN, top = NaN] = match(
      page,
      /\/MediaBox \[(\S+) (\S+) (\S+) (\S+)\]/,
    ).map(Number);
    const [length, content = ''] = match(
      follow(page, 'Contents'),
      /^<<.*\/Length (\d+).*>>\nstream\n([^]*)\nendstream$/,
    );
    expect(content).toHaveLength(Number(length));

    const shown: { text: string; font: string; size: number; x: number; y: number }[] = [];
    let state = { inText: false, font: '', size: 0, x: 0, y: 0 };
    let operands: string[] = [];
    for (const token of content.match(/\((?:\\.|[^\\()])*\)|[^\s()]+/g) ?? []) {
      if (!/^[A-Za-z]/.test(token)) {
        operands.push(token);
        continue;
      }
      const [first = '', second = ''] = operands;
      operands = [];
      expect(state.inText).toBe(token !== 'BT');
      if (token === 'BT') state = { ...state, inText: true, x: 0, y: 0 };
      else if (token === 'ET') state.inText = false;
      else if (token === 'Tf') state = { ...state, font: follow(page, first.slice(1), 'Font'), size: Number(second) };
      else if (token === 'Td') state = { ...state, x: state.x + Number(first), y: state.y + Number(second) };
      else if (token === 'Tj') shown.push({ ...state, text: first.slice(1, -1).replace(/\\(.)/g, '$1') });
      else throw new Error(`unknown operator ${token}`);
    }
    expect(state.inText).toBe(false);
    return { left, bottom, right, top, shown };
  };

  it('opens as one page that shows each line in Helvetica, inside the page and without overlap', () => {
    const lines = ['Invoice', 'Invoice for a\\b (c)', 'Plan: Pro', 'Thank you'];
    const { left, bottom, right, top, shown } = readPdf(simplePdf(lines));
    expect(shown.map(({ text }) => text)).toEqual(lines);
    let ceiling = top;
    for (const { text, font, size, x, y } of shown) {
      expect(font).toMatch(/\/Subtype \/Type1\b/);
      expect(font).toMatch(/\/BaseFont \/Helvetica[\s>]/);
      expect(size).toBeGreaterThan(0);
      expect(x).toBeGreaterThanOrEqual(left);
      // Helvetica の字幅は、@ を除く ASCII ではフォントサイズを超えない。
      expect(x + text.length * size).toBeLessThanOrEqual(right);
      expect(y + size).toBeLessThanOrEqual(ceiling);
      expect(y).toBeGreaterThanOrEqual(bottom);
      ceiling = y;
    }
  });

  it('opens as one page without visible text for an empty list', () => {
    expect(readPdf(simplePdf([])).shown.map(({ text }) => text).join('')).toBe('');
  });
});
