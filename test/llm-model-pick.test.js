import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pickModel, MODEL } from '../src/backend/llm-fieldreport.js';

test('picks the cheapest active Haiku the site lists, else the cheapest active model, else the default', () => {
  const p = (i, o) => ({ inputCreditsPerMillionTokens: i, outputCreditsPerMillionTokens: o });
  assert.equal(pickModel([
    { model: 'sonnet-x', status: 'active', class: 'sonnet', pricing: p(3, 15) },
    { model: 'haiku-old', status: 'deprecated', class: 'haiku', pricing: p(0.1, 0.1) },
    { model: 'haiku-b', status: 'active', class: 'haiku', pricing: p(1, 5) },
    { model: 'haiku-a', status: 'active', class: 'haiku', pricing: p(0.8, 4) },
  ]), 'haiku-a');
  assert.equal(pickModel([{ model: 'sonnet-x', status: 'active', class: 'sonnet', pricing: p(3, 15) }]), 'sonnet-x');
  assert.equal(pickModel([]), MODEL);
  assert.equal(pickModel(undefined), MODEL);
});
