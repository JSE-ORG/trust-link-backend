import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { AdminNotificationsQueryDto } from './admin-notifications-query.dto';

async function failingProperties(
  overrides: Record<string, unknown>,
): Promise<string[]> {
  const dto = plainToInstance(AdminNotificationsQueryDto, overrides);
  const errors = await validate(dto);
  return errors.map((error) => error.property);
}

describe('AdminNotificationsQueryDto', () => {
  it.each(['EMAIL', 'SMS'])('accepts channel %s', async (channel) => {
    await expect(failingProperties({ channel })).resolves.toEqual([]);
  });

  it('rejects an unsupported channel', async () => {
    await expect(failingProperties({ channel: 'emial' })).resolves.toContain(
      'channel',
    );
  });

  it.each([
    'FUNDED',
    'SHIPPED',
    'DELIVERED',
    'DISPUTED',
    'COMPLETED',
    'REFUNDED',
    'CANCELLED',
    'DELAYED',
    'EXCEPTION',
  ])('accepts notification type %s', async (type) => {
    await expect(failingProperties({ type })).resolves.toEqual([]);
  });

  it('rejects an unsupported notification type', async () => {
    await expect(failingProperties({ type: 'UNKNOWN' })).resolves.toContain(
      'type',
    );
  });

  it('rejects a reversed date range', async () => {
    await expect(
      failingProperties({ from: '2026-06-01', to: '2026-05-31' }),
    ).resolves.toContain('to');
  });

  it('allows a timestamp later on the date-only upper bound day', async () => {
    await expect(
      failingProperties({
        from: '2026-05-31T23:59:59.999Z',
        to: '2026-05-31',
      }),
    ).resolves.toEqual([]);
  });
});
