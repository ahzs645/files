import { test, expect } from 'bun:test';
import { rememberReviewModel, rememberedReviewModel } from './review-model-memory';

test('the last computer and model are remembered per browser; incomplete or broken values are ignored', () => {
  const store = new Map<string, string>(), storage = { getItem: (key: string) => store.get(key) ?? null, setItem: (key: string, value: string) => void store.set(key, value) };
  expect(rememberedReviewModel(storage)).toBeNull();
  rememberReviewModel({ modelProfileId: 'hosted-1' }, storage);
  expect(rememberedReviewModel(storage)).toBeNull();
  rememberReviewModel({ computerId: 'c1', modelProfileId: 'codex:c1', cliSelection: { cliProvider: 'codex' } }, storage);
  expect(rememberedReviewModel(storage)).toEqual({ computerId: 'c1', modelProfileId: 'codex:c1', cliSelection: { cliProvider: 'codex' } });
  store.set('procurement:review-model:v1', '{broken');
  expect(rememberedReviewModel(storage)).toBeNull();
  expect(rememberedReviewModel({ getItem: () => { throw Error('blocked'); } })).toBeNull();
  expect(() => rememberReviewModel({ computerId: 'c', modelProfileId: 'm' }, { setItem: () => { throw Error('blocked'); } })).not.toThrow();
});
