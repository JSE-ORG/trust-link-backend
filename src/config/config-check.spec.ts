import { checkConfig, parseEnvFile } from '../../scripts/config-check';

const VALID_ENV: Record<string, string> = {
  DATABASE_URL: 'postgresql://trustlink:trustlink@localhost:5432/trustlink',
  SEP10_JWT_SECRET: 'a-very-long-jwt-secret-with-at-least-32-characters',
  PRESIGN_SECRET: 'presign-secret-value',
  SYSTEM_SIGNER_SECRET:
    'SAIJDXETR5B7YFPH7SUOISWVBHHSI46JLYFDCWDMEV2L46XAHASPP35C',
  CONTRACT_ID: 'CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABSC4',
  ADMIN_ADDRESS: 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5',
  NODE_ENV: 'test',
  STELLAR_NETWORK: 'TESTNET',
  PORT: '3000',
};

describe('config-check', () => {
  it('passes for a valid environment', () => {
    const result = checkConfig(VALID_ENV);
    expect(result.ok).toBe(true);
    expect(result.errors).toEqual([]);
  });

  it('reports every invalid key at once without leaking secret values', () => {
    const secret = 'short-secret-should-not-appear';
    const result = checkConfig({
      ...VALID_ENV,
      DATABASE_URL: '',
      SEP10_JWT_SECRET: secret,
      ADMIN_ADDRESS: 'INVALID_KEY',
      PORT: 'not-a-number',
    });

    expect(result.ok).toBe(false);
    expect(result.errors.length).toBeGreaterThanOrEqual(4);
    const joined = result.errors.join('\n');
    expect(joined).toContain('DATABASE_URL');
    expect(joined).toContain('SEP10_JWT_SECRET');
    expect(joined).toContain('ADMIN_ADDRESS');
    expect(joined).toContain('PORT');
    expect(joined).not.toContain(secret);
  });

  it('parses .env file content ignoring comments and stripping quotes', () => {
    const parsed = parseEnvFile(
      '# comment\nPORT=3000\nNODE_ENV="test"\nEMPTY=\n',
    );
    expect(parsed).toEqual({
      PORT: '3000',
      NODE_ENV: 'test',
      EMPTY: '',
    });
  });
});
