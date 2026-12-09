import { describe, it, expect } from 'vitest';
import * as contracts from '../index';
import goldenFixtures from './golden-fixtures.json';

describe('AUD-07 Phase C: Golden Contract Compatibility (Zod v3 -> v4.6.7)', () => {
  for (const fixture of goldenFixtures) {
    it(`preserves exact v3 behavior for ${fixture.name}`, () => {
      const schema = (contracts as Record<string, any>)[fixture.schema];
      expect(schema).toBeDefined();
      const result = schema.safeParse(fixture.input);
      expect(result.success).toBe(fixture.expectedSuccess);
      if (fixture.expectedSuccess) {
        expect(result.data).toEqual(fixture.expectedData);
      }
    });
  }
});
