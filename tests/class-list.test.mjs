import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readClassList } from '../src/helpers/classListFile.js';
import { validateClassList, matchesClassEntry } from '../shared/classList.js';

const example = { studentId: '2023-82461', name: 'Test Student', email: 'test@dnsc.edu.ph' };
const csv = text => readClassList(new File([text], 'class.csv'));

test('BSIT column labels, preamble and repeated headers are supported without importing personal details', async () => {
  const header = 'No.,Surname,First Name,M.I.,Student ID,DNSC Email,Address,Phone';
  const rows = validateClassList(await csv('BSIT 2-D\r\n' + header + '\r\n1,Cruz,"Ari May",L.,2023-82461,,private,1234\r\n' + header));
  assert.deepEqual(rows, [{ studentId: example.studentId, surname: 'Cruz', firstName: 'Ari May',
    middleInitial: 'L.', name: 'Ari May L. Cruz', email: '' }]);
});

test('a blank roster email matches by ID regardless of name, and a name alone cannot claim a row', () => {
  const [entry] = validateClassList([{ studentId: example.studentId, name: 'Ari May L. Cruz' }]);
  assert.ok(matchesClassEntry(entry, { ...example, name: 'Ari May Cruz' }));
  assert.ok(matchesClassEntry(entry, example));
  assert.equal(matchesClassEntry(entry, { ...example, name: entry.name, studentId: '2023-99999' }), false);
  assert.equal(matchesClassEntry(entry, { ...example, name: entry.name, studentId: '' }), false);
});

test('an email in the list must also match the verified account', () => {
  const [entry] = validateClassList([{ ...example, email: ' TEST@DNSC.EDU.PH ' }]);
  assert.ok(matchesClassEntry(entry, example));
  assert.equal(matchesClassEntry(entry, { ...example, email: 'other@dnsc.edu.ph' }), false);
  assert.equal(matchesClassEntry(entry, { ...example, studentId: '2023-88888' }), false);
  assert.equal(matchesClassEntry({ ...entry, email: '' }, { ...example, email: 'test@example.org' }), false);
});

test('rejects ambiguous, incomplete and oversized lists', async () => {
  await assert.rejects(csv('First Name,Surname\nSample,Name'), /Student ID/);
  await assert.rejects(csv('Full Name,Student ID\n"Test,1234'), /quoted/);
  assert.throws(() => validateClassList([example, example]), /Duplicate student ID/);
  assert.throws(() => validateClassList([example, { ...example, studentId: 'OTHER' }]), /Duplicate DNSC/);
  assert.throws(() => validateClassList([{ ...example, email: 'bad@example.org' }]), /DNSC/);
  assert.throws(() => validateClassList([{ ...example, studentId: '' }]), /ID/);
  assert.throws(() => validateClassList(new Array(151).fill(example)), /150/);
  await assert.rejects(readClassList({ size: 4 * 1024 * 1024 }), /3 MB/);
});
