import { test } from 'node:test';
import assert from 'node:assert/strict';
import { withSpelledLastName as fix } from '../lib/names.js';

test('spelled last names win over misheard ones', () => {
  assert.equal(fix('Nick Pocos Jr.', 'Vasquez'), 'Nick Vasquez Jr.');
  assert.equal(fix('Nick Pocos junior', 'V, A, S, Q, U, E, Z.'), 'Nick Vasquez junior');
  assert.equal(fix('Dana', 'REYES'), 'Dana Reyes');
  assert.equal(fix('Dana Reeves', 'Dana Reyes'), 'Dana Reyes');
  assert.equal(fix('Sean Obrian', "O'Brien"), "Sean O'Brien");
  assert.equal(fix('Ana Delacrew', 'De La Cruz'), 'Ana De La Cruz');
  assert.equal(fix('Ann Campbell', 'Bell'), 'Ann Bell');
  assert.equal(fix('Jo Nunyes', 'Nuñez'), 'Jo Nuñez');
});

test('names that already match, or junk spellings, are left alone', () => {
  assert.equal(fix('Mary Ann Smith', 'Smith'), 'Mary Ann Smith');
  assert.equal(fix('Ana De La Cruz', 'Delacruz'), 'Ana De La Cruz');
  assert.equal(fix('Vasquez', 'Vasquez'), 'Vasquez');
  for (const junk of [undefined, null, '', 'n/a', '702-555-0142', 'X']) assert.equal(fix(' Jane Doe ', junk), 'Jane Doe');
});
