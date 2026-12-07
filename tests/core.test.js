'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const Core = require('../core.js');
const legacy = () => ({ kasalar: [{ id: 'a', name: 'Ana', parentId: null, createdAt: '2026-11-01' }, { id: 'b', name: 'Alt', parentId: 'a', createdAt: '2026-11-01' }], transactions: [{ id: 't1', kasaId: 'b', amount: 0.1, type: 'income', date: '2026-11-15', createdAt: '2026-11-15', customerName: 'İpek', description: 'Satış' }, { id: 't2', kasaId: 'a', amount: 0.2, type: 'income', date: '2026-11-14', createdAt: '2026-11-14' }], activeKasaId: 'a' });
const filters = () => ({ searchText: '', type: 'all', startDate: '', endDate: '', minAmount: '', maxAmount: '' });
test('legacy records migrate to integer cents and round once', () => {
  const input = legacy(); input.transactions[0].amount = 1.235;
  const state = Core.normalizeState(input);
  assert.equal(state.version, 2); assert.equal(state.transactions[0].amountCents, 124);
  assert.equal(input.transactions[0].amount, 1.235);
  assert.deepEqual(Core.normalizeState(JSON.parse(JSON.stringify(state))), state);
});
test('missing legacy creation times gain deterministic defaults', () => {
  const input = legacy(); delete input.kasalar[0].createdAt; delete input.transactions[0].createdAt;
  assert.equal(Core.normalizeState(input).transactions[0].createdAt, '2026-11-15T12:00:00.000Z');
});
test('money parsing is exact, accepts Turkish decimal commas and rejects unsafe amounts', () => {
  assert.equal(Core.parseCents('1234,56'), 123456); assert.equal(Core.parseCents('0.01'), 1);
  assert.equal(Core.parseCents('1.234'), 123400);
  assert.equal(Core.parseCents('1.234,56'), 123456);
  assert.equal(Core.parseCents('1.234.567,89'), 123456789);
  assert.equal(Core.parseCents('0', true), 0);
  assert.equal(Core.roundCents(10.075), 1008);
  assert.equal(Core.roundCents(1.005), 101);
  assert.equal(Core.roundCents(1e-7), 0);
  for (const input of ['0', '-1', '12.34,56', '1.23.456', '1.234,567', '1..234,56', '1,234.56', 'Infinity', '1e9', '', '10000000001']) assert.throws(() => Core.parseCents(input));
  assert.equal(Core.totals(Core.normalizeState(legacy()).transactions).income, 30);
});
test('cycles, missing parents, duplicate identifiers and normalized names are rejected', () => {
  const change = [x => { x.kasalar[0].parentId = 'b'; }, x => { x.kasalar[1].parentId = 'missing'; }, x => { x.kasalar[1].id = 'a'; }, x => { x.kasalar[1].name = '  ANA '; }, x => { x.transactions[0].kasaId = 'missing'; }, x => { x.transactions[1].id = 't1'; }];
  for (const mutate of change) { const input = legacy(); mutate(input); assert.throws(() => Core.normalizeState(input)); }
});
test('invalid dates, nonfinite and string amounts, types and future versions are rejected', () => {
  const change = [x => { x.transactions[0].date = '2026-02-30'; }, x => { x.transactions[0].amount = Infinity; }, x => { x.transactions[0].amount = '5'; }, x => { x.transactions[0].type = 'income" onclick="alert(1)'; }, x => { x.version = 99; }];
  for (const mutate of change) { const input = legacy(); mutate(input); assert.throws(() => Core.normalizeState(input)); }
});
test('included descendants exclude the entire branch below an excluded account', () => {
  const input = legacy(); input.kasalar.push({ id: 'c', name: 'Torun', parentId: 'b' });
  const state = Core.normalizeState(input);
  assert.deepEqual([...Core.descendants(state.kasalar, 'a', true)], ['a', 'b', 'c']);
  state.kasalar[1].includeInParentTotals = false;
  assert.deepEqual([...Core.descendants(state.kasalar, 'a', true)], ['a']);
  assert.deepEqual([...Core.descendants(state.kasalar, 'a')], ['a', 'b', 'c']);
});
test('filters combine dates, Turkish search, type and amount without mutating records', () => {
  const txs = Core.normalizeState(legacy()).transactions;
  const f = { ...filters(), searchText: 'ipek', minAmount: '0', maxAmount: '0,10', startDate: '2026-11-15', endDate: '2026-11-15' };
  assert.deepEqual(Core.filterTransactions(txs, f).map(t => t.id), ['t1']);
  assert.equal(txs.length, 2);
  assert.equal(Core.filterTransactions([{ ...txs[0], customerName: '  İPEK   ÇAĞRI ' }], { ...filters(), searchText: 'İpek Çağrı' }).length, 1);
  assert.throws(() => Core.filterTransactions(txs, { ...f, endDate: '2026-11-01' }));
  assert.throws(() => Core.filterTransactions(txs, { ...filters(), minAmount: '10', maxAmount: '1' }));
});
test('valid documents round-trip; HTML, SVG, injected attributes and incorrect sizes are rejected', () => {
  const file = { id: 'doc', name: 'test.txt', type: 'text/plain', size: 3, url: 'data:text/plain;base64,YWJj' };
  assert.deepEqual(Core.attachment(file), file);
  for (const patch of [{ url: 'javascript:alert(1)' }, { type: 'text/html', url: 'data:text/html;base64,YWJj' }, { type: 'image/svg+xml' }, { url: 'x" onerror="alert(1)' }, { size: 100 }, { id: '"><img src=x>' }]) assert.throws(() => Core.attachment({ ...file, ...patch }));
  const large = 'a'.repeat(1024 * 1024);
  assert.equal(Core.attachment({ ...file, size: large.length, url: 'data:text/plain;base64,' + Buffer.from(large).toString('base64') }).size, large.length);
});
test('persistence failure and stale snapshots never replace the previous saved data', () => {
  let raw = JSON.stringify(legacy()), fail = false;
  const storage = { getItem: () => raw, setItem: (key, value) => { if (fail) throw Object.assign(new Error('quota'), { name: 'QuotaExceededError' }); raw = value; } };
  const expected = raw, candidate = Core.normalizeState(legacy());
  fail = true; assert.throws(() => Core.saveSnapshot(storage, 'key', candidate, expected)); assert.equal(raw, expected);
  fail = false; raw = 'other tab'; assert.throws(() => Core.saveSnapshot(storage, 'key', candidate, expected)); assert.equal(raw, 'other tab');
  raw = expected; const result = Core.saveSnapshot(storage, 'key', candidate, expected); assert.equal(JSON.parse(raw).version, 2); assert.equal(result.raw, raw);
});
test('local calendar date and strict date validation', () => {
  assert.equal(Core.localDate(new Date(2026, 10, 15, 0, 30)), '2026-11-15');
  assert.equal(Core.validDate('2024-02-29'), true); assert.equal(Core.validDate('2026-02-29'), false);
});


test('TL fields immediately group whole lira and keep the caret before generated kuruş', () => {
  let field = { value: '', selectionStart: 0, selectionEnd: 0 };
  const expected = [['1,00', 1], ['12,00', 2], ['123,00', 3], ['1.234,00', 5]];
  for (const [i, digit] of [...'1234'].entries()) {
    field = Core.editMoneyInput(field.value, field.selectionStart, field.selectionEnd, { inputType: 'insertText', data: digit });
    assert.equal(field.accepted, true);
    assert.equal(field.value, expected[i][0]);
    assert.equal(field.selectionStart, expected[i][1]);
    assert.equal(field.selectionEnd, field.selectionStart);
  }
  field = Core.editMoneyInput(field.value, field.selectionStart, field.selectionEnd, { data: ',' });
  assert.equal(field.selectionStart, 6);
  field = Core.editMoneyInput(field.value, field.selectionStart, field.selectionEnd, { data: '5' });
  assert.equal(field.value, '1.234,50'); assert.equal(field.selectionStart, 7);
  field = Core.editMoneyInput(field.value, field.selectionStart, field.selectionEnd, { data: '6' });
  assert.equal(field.value, '1.234,56'); assert.equal(Core.parseCents(field.value), 123456);
  const extraFraction = Core.editMoneyInput(field.value, 8, 8, { data: '7' });
  assert.equal(extraFraction.accepted, false); assert.equal(extraFraction.value, '1.234,56');
});

test('money formatting preserves numeric caret and selection across grouping and leading zero cleanup', () => {
  assert.deepEqual(Core.formatMoneyInput('1234', 4), { value: '1.234,00', selectionStart: 5, selectionEnd: 5, accepted: true });
  assert.deepEqual(Core.formatMoneyInput('1234,56', 5, 7), { value: '1.234,56', selectionStart: 6, selectionEnd: 8, accepted: true });
  assert.deepEqual(Core.formatMoneyInput('0001234', 7), { value: '1.234,00', selectionStart: 5, selectionEnd: 5, accepted: true });
  assert.deepEqual(Core.formatMoneyInput('1.234,5', 7), { value: '1.234,50', selectionStart: 7, selectionEnd: 7, accepted: true });
  assert.deepEqual(Core.formatMoneyInput(''), { value: '', selectionStart: 0, selectionEnd: 0, accepted: true });
  assert.equal(Core.formatMoneyInput('0').value, '0,00');
  assert.throws(() => Core.parseCents('0,00'));
  assert.equal(Core.parseCents('0,00', true), 0);
});

test('whole and fractional money edits preserve sections and skip generated separators', () => {
  const edit = (value, start, end, inputType, data = null) => Core.editMoneyInput(value, start, end, { inputType, data });
  assert.deepEqual(edit('1.234,56', 2, 2, 'deleteContentBackward'), { value: '234,56', selectionStart: 0, selectionEnd: 0, accepted: true });
  assert.deepEqual(edit('1.234,56', 1, 1, 'insertText', '9'), { value: '19.234,56', selectionStart: 2, selectionEnd: 2, accepted: true });
  assert.equal(edit('1.234,56', 6, 8, 'insertText', '7').value, '1.234,70');
  assert.equal(edit('12,34', 4, 4, 'deleteContentBackward').value, '12,40');
  assert.deepEqual(edit('1.234,56', 0, 8, 'deleteByCut'), { value: '', selectionStart: 0, selectionEnd: 0, accepted: true });
  assert.equal(edit('1,00', 0, 1, 'deleteContentBackward').value, '');
  const decimalKey = edit('12,00', 2, 2, 'insertText', '.');
  assert.equal(decimalKey.value, '12,00'); assert.equal(decimalKey.selectionStart, 3);
  assert.equal(edit('12,34', 3, 3, 'deleteContentBackward').selectionStart, 2);
});

test('paste accepts exact Turkish and legacy decimals without silently repairing malformed amounts', () => {
  for (const [input, expected, cents] of [['1250', '1.250,00', 125000], ['1250.50', '1.250,50', 125050], ['1.250,50', '1.250,50', 125050], ['0,01', '0,01', 1]]) {
    const pasted = Core.editMoneyInput('7,00', 0, 4, { inputType: 'insertFromPaste', data: input });
    assert.equal(pasted.accepted, true, input); assert.equal(pasted.value, expected, input);
    assert.equal(Core.parseCents(pasted.value), cents, input);
  }
  for (const input of ['1,250.50', '12.34,56', '-20', '1e4', '12x', '1,234', '10.000.000.000,01']) {
    const pasted = Core.editMoneyInput('7,00', 0, 4, { inputType: 'insertFromPaste', data: input });
    assert.deepEqual(pasted, { value: '7,00', selectionStart: 0, selectionEnd: 4, accepted: false }, input);
    assert.equal(Core.formatMoneyInput(input).accepted, false, input);
  }
  assert.equal(Core.editMoneyInput('7,00', 1, 1, { inputType: 'historyUndo' }).accepted, false);
});

test('money formatting keeps maximum values exact and refuses unsafe digit insertions', () => {
  const maximum = '10.000.000.000,00';
  assert.equal(Core.parseCents(maximum), Core.MAX_CENTS);
  assert.equal(Core.formatMoneyInput(maximum).value, maximum);
  const cursor = maximum.indexOf(',');
  const oversized = Core.editMoneyInput(maximum, cursor, cursor, { data: '1' });
  assert.equal(oversized.accepted, false); assert.equal(oversized.value, maximum);
  assert.equal(Core.formatMoneyInput('10000000000,01').accepted, false);
  assert.equal(Core.formatMoneyInput('9'.repeat(100)).accepted, false);
  let seed = 23849;
  for (let i = 0; i < 500; i++) {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    const cents = seed * 100 + i % 100;
    const rendered = Core.formatMoneyInput(Core.centsInput(cents));
    assert.equal(rendered.accepted, true); assert.equal(Core.parseCents(rendered.value, true), cents);
    assert.ok(rendered.selectionStart >= 0 && rendered.selectionEnd <= rendered.value.length);
  }
});
