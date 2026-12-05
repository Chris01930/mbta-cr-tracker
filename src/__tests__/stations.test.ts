/// <reference types="jest" />
import { nearestStation } from '../lib/stations';

describe('nearestStation', () => {
  test('resolves a coordinate to the closest CR station', () => {
    // North Station, Boston (~42.3655, -71.0611).
    const st = nearestStation(42.3655, -71.0611);
    expect(st).not.toBeNull();
    expect(st!.name.toLowerCase()).toContain('north station');
    expect(st!.distMi).toBeLessThan(0.5);
  });

  test('invalid input -> null', () => {
    expect(nearestStation(NaN, -71)).toBeNull();
  });
});
