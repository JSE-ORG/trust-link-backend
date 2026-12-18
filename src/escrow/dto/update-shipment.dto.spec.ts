import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { UpdateShipmentDto } from './update-shipment.dto';

describe('UpdateShipmentDto', () => {
  it('accepts omitted carrier', async () => {
    const dto = plainToInstance(UpdateShipmentDto, {
      trackingId: 'TRK-123456',
    });
    const errors = await validate(dto);
    expect(errors).toHaveLength(0);
  });

  it.each(['GIGL', 'TERMINAL_AFRICA'])(
    'accepts registered carrier %s',
    async (carrier) => {
      const dto = plainToInstance(UpdateShipmentDto, {
        trackingId: 'SH-123456',
        carrier,
      });
      const errors = await validate(dto);
      expect(errors).toHaveLength(0);
      expect(dto.carrier).toBe(carrier);
    },
  );

  it('rejects an unknown carrier name', async () => {
    const dto = plainToInstance(UpdateShipmentDto, {
      trackingId: 'TRK-123456',
      carrier: 'DHL_TYPO',
    });
    const errors = await validate(dto);
    expect(errors.length).toBeGreaterThan(0);
    expect(errors[0].property).toBe('carrier');
  });
});
