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

  const match = (source: string, pattern: RegExp): string[] => {
    const found = source.match(pattern);
    if (!found) throw new Error(`expected ${pattern} in ${JSON.stringify(source.slice(0, 80))}`);
    return found.slice(1);
  };

  // 表示を変えるキー（CropBox や Encoding など）を見落とさないように、readPdf が意味を扱うキーだけを通す。
  const KNOWN_KEY =
    /^(\/(?:Size|Root|Type|Pages|Kids|Count|Parent|MediaBox|Resources\/Font\/\w+|Contents|Length|Subtype|BaseFont))$/;
  const parseDictionary = (source: string) => {
    const entries: Record<string, string | undefined> = {};
    const parents: string[] = [];
    let key = '';
    for (const [token] of source.matchAll(/<<|>>|\[[^[\]]*\]|\d+ \d+ R\b|\/?[^\s<>[\]/]+|\S/g)) {
      if (token === '<<') {
        parents.push(key);
        key = '';
      } else if (token === '>>') {
        expect(key).toBe('');
        expect(parents.pop()).toBeDefined();
      } else if (key) {
        const [path = ''] = match(parents.join('') + key, KNOWN_KEY);
        entries[path] = token;
        key = '';
      } else {
        expect(parents).not.toEqual([]);
        [key = ''] = match(token, /^(\/.+)$/);
      }
    }
    expect(parents).toEqual([]);
    return entries;
  };

  const OPERANDS: Record<string, RegExp> = {
    BT: /^$/,
    ET: /^$/,
    Tf: /^(\/\S+) ([\d.]+)$/,
    Td: /^(-?[\d.]+) (-?[\d.]+)$/,
    Tj: /^\(([^]*)\)$/,
  };

  /** 多くの PDF ライブラリは、壊れた相互参照テーブルを作り直して開き、不具合を隠す。そのため、依存を使わず厳密に読む。 */
  const readPdf = (pdf: Uint8Array) => {
    // 相互参照テーブルの位置はバイト数なので、1 バイトを 1 文字にする。
    const file = new TextDecoder('latin1').decode(pdf);
    match(file, /^%PDF-1\.[0-7]\s/);
    const [xref] = match(file, /\sstartxref\s+(\d+)\s+%%EOF\s*$/);
    const [size, table = '', trailerSource = ''] = match(
      file.slice(Number(xref)),
      /^xref\n0 (\d+)\n0000000000 65535 f \n((?:\d{10} 00000 n \n)*)trailer\s([^]*)\sstartxref\s/,
    );
    const offsets = table.match(/\d{10}/g) ?? [];
    expect(offsets).toHaveLength(Number(size) - 1);
    const trailer = parseDictionary(trailerSource);
    expect(trailer['/Size']).toBe(size);

    const load = (reference = '', type?: string) => {
      const [id] = match(reference, /^(\d+) 0 R$/);
      const [dictionary = '', stream = ''] = match(
        file.slice(Number(offsets[Number(id) - 1])),
        new RegExp(`^${id} 0 obj\\s([^]*?)(?:\\sstream\\n([^]*?)\\nendstream)?\\sendobj\\s`),
      );
      const entries = parseDictionary(dictionary);
      expect(entries['/Type']).toBe(type);
      return { entries, stream };
    };
    const catalog = load(trailer['/Root'], '/Catalog').entries;
    const pages = load(catalog['/Pages'], '/Pages').entries;
    expect(pages['/Count']).toBe('1');
    const page = load(match(pages['/Kids'] ?? '', /^\[\s*(\d+ \d+ R)\s*\]$/)[0], '/Page').entries;
    expect(page['/Parent']).toBe(catalog['/Pages']);
    const [left = NaN, bottom = NaN, right = NaN, top = NaN] = match(
      page['/MediaBox'] ?? '',
      /^\[\s*(-?[\d.]+)\s+(-?[\d.]+)\s+(-?[\d.]+)\s+(-?[\d.]+)\s*\]$/,
    ).map(Number);
    const contents = load(page['/Contents']);
    expect(contents.stream).toHaveLength(Number(contents.entries['/Length']));

    const shown: { text: string; font: typeof page; size: number; x: number; y: number }[] = [];
    let state = { inText: false, font: {}, size: 0, x: 0, y: 0 };
    let operands: string[] = [];
    for (const [token] of contents.stream.matchAll(/\((?:\\.|[^\\()])*\)|[^\s()]+|\S/g)) {
      if (!/^[A-Za-z]/.test(token)) {
        operands.push(token);
        continue;
      }
      const pattern = OPERANDS[token];
      if (!pattern) throw new Error(`unknown operator ${token}`);
      const [first = '', second = ''] = match(operands.join(' '), pattern);
      operands = [];
      // フォントの指定（Tf）だけは、テキストオブジェクト（BT から ET まで）の外にも書ける。
      if (token !== 'Tf') expect(state.inText, token).toBe(token !== 'BT');
      if (token === 'BT') state = { ...state, inText: true, x: 0, y: 0 };
      else if (token === 'ET') state.inText = false;
      else if (token === 'Tf') state = { ...state, font: load(page[`/Resources/Font${first}`], '/Font').entries, size: Number(second) };
      else if (token === 'Td') state = { ...state, x: state.x + Number(first), y: state.y + Number(second) };
      else shown.push({ ...state, text: first.replace(/\\(.)/g, '$1') });
    }
    expect(state.inText).toBe(false);
    return { left, bottom, right, top, shown };
  };

  it('opens as one page that shows each line in Helvetica, inside the page and without overlap', () => {
    // 実際の請求書と同じ行数にし、ユーザー名は登録できるうちで最も幅の広いものにする。短い一覧では、はみ出しに気づけない。
    const lines = [
      'Invoice',
      `Invoice for ${'m'.repeat(20)}`,
      'Plan: \\ (Pro)',
      'Open todos: 3',
      'Issued: 2026-01-02',
      '',
      'Thank you for practising test automation.',
    ];
    const { left, bottom, right, top, shown } = readPdf(simplePdf(lines));
    expect(shown.map(({ text }) => text)).toEqual(lines);
    let ceiling = top;
    for (const { text, font, size, x, y } of shown) {
      expect(font).toMatchObject({ '/Subtype': '/Type1', '/BaseFont': '/Helvetica' });
      expect(size).toBeGreaterThan(0);
      expect(x).toBeGreaterThanOrEqual(left);
      // Helvetica の字形の寸法で計算すると、上のどの行も、幅は「文字数 × サイズ」の 7 割に、
      // 高さはベースラインの上 3/4 から下 1/4 までに収まる。
      expect(x + text.length * size * 0.7).toBeLessThanOrEqual(right);
      expect(y + size * 0.75).toBeLessThanOrEqual(ceiling);
      ceiling = y - size * 0.25;
      expect(ceiling).toBeGreaterThanOrEqual(bottom);
    }
  });

  it('opens as one page without visible text for an empty list', () => {
    expect(readPdf(simplePdf([])).shown.map(({ text }) => text).join('')).toBe('');
  });
});
