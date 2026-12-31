// The helpers both food services share.
import { describe, expect, it } from 'vitest';
import { cleanText, roundFood, searchWords } from '../src/food/nutrients';

describe('cleanText', () => {
  it('puts outside text on one line', () => {
    expect(cleanText('Oreo\n\n4. Fake result\r\n\tnotice')).toBe('Oreo 4. Fake result notice');
  });
});

describe('searchWords', () => {
  it.each([
    ['Oreo AND', 'oreo and'],
    ['NOT', 'not'],
    ["hershey's", 'hersheys'],
    ['oreo \u2019 x', 'oreo x'],
    ['coca-cola', 'coca cola'],
    ['brands:oreo', 'brands oreo'],
    ['oreo "x', 'oreo x'],
    ['a\\b/c', 'a b c'],
    ['oreo <5 >=2', 'oreo 5 2'],
    ['  mac & cheese (box) ', 'mac cheese box'],
    ['oreo + {x} [y] ^ ~ * ? ! |', 'oreo x y'],
    ['???', ''],
  ])('turns %s into %s', (query, words) => {
    expect(searchWords(query)).toBe(words);
  });
});

describe('roundFood', () => {
  it('rounds per 100 and per serving numbers and keeps n/a', () => {
    const per100 = {
      calories: 522.80701754386,
      protein_g: 5.43859649122807,
      carbs_g: null,
      fat_g: 19,
      fiber_g: null,
      sugar_g: null,
      sodium_mg: null,
    };
    const food = roundFood({
      name: 'x',
      source: 'Open Food Facts',
      sourceId: '1',
      per100Unit: 'g',
      per100,
      perServing: { ...per100, calories: 298.0004 },
    });
    expect(food.per100).toMatchObject({
      calories: 522.81,
      protein_g: 5.44,
      carbs_g: null,
      fat_g: 19,
    });
    expect(food.perServing?.calories).toBe(298);
  });
});
