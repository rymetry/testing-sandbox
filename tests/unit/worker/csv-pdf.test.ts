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
});
