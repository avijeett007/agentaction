import type { Config } from '../../src/config';

/** Reads the config afresh with APPROVAL_USE_WINDOW_SEC set to `value`. */
function useWindowWith(value: string | undefined): number {
  const saved = process.env.APPROVAL_USE_WINDOW_SEC;
  if (value === undefined) delete process.env.APPROVAL_USE_WINDOW_SEC;
  else process.env.APPROVAL_USE_WINDOW_SEC = value;
  try {
    let loaded: Config | undefined;
    jest.isolateModules(() => {
      loaded = (require('../../src/config') as { config: Config }).config;
    });
    return loaded!.approvalUseWindowSec;
  } finally {
    if (saved === undefined) delete process.env.APPROVAL_USE_WINDOW_SEC;
    else process.env.APPROVAL_USE_WINDOW_SEC = saved;
  }
}

describe('approvalUseWindowSec', () => {
  it('is ten minutes unless told otherwise', () => {
    expect(useWindowWith(undefined)).toBe(600);
  });

  it('takes a value inside the bounds as given', () => {
    expect(useWindowWith('120')).toBe(120);
    expect(useWindowWith('1800')).toBe(1800);
  });

  it('clamps a value outside the bounds rather than failing to boot', () => {
    // Too short and a person cannot get back to the agent in time; too long
    // and an approval nobody came back for stays spendable.
    expect(useWindowWith('5')).toBe(60);
    expect(useWindowWith('86400')).toBe(3600);
  });

  it('falls back to the default for nonsense', () => {
    expect(useWindowWith('soon')).toBe(600);
    expect(useWindowWith('-30')).toBe(600);
  });
});
