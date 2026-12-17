/**
 * Unit tests for LogisticsProviderRegistry (issues #1146, #1291).
 *
 * Covers carrier detection rules, provider routing, and fallback behaviour.
 * No real HTTP calls or database access.
 */

import { Logger } from '@nestjs/common';
import {
  DEFAULT_CARRIER,
  LogisticsProviderRegistry,
  SUPPORTED_CARRIERS,
  TERMINAL_AFRICA_CARRIER,
} from './logistics-provider.registry';
import { GiglLogisticsService } from './gigl/gigl-logistics.service';
import { TerminalAfricaLogisticsService } from './terminal-africa/terminal-africa-logistics.service';

function makeProviderMock(carrier: string): jest.Mocked<
  Pick<GiglLogisticsService, 'getStatus' | 'getTrackingDetails'>
> {
  return {
    getStatus: jest.fn().mockResolvedValue({
      status: 'IN_TRANSIT',
      carrier,
      events: [],
    }),
    getTrackingDetails: jest.fn().mockResolvedValue({
      status: 'IN_TRANSIT',
      carrier,
      events: [],
    }),
  };
}

describe('LogisticsProviderRegistry', () => {
  let registry: LogisticsProviderRegistry;
  let gigl: ReturnType<typeof makeProviderMock>;
  let terminalAfrica: ReturnType<typeof makeProviderMock>;

  beforeEach(() => {
    gigl = makeProviderMock(DEFAULT_CARRIER);
    terminalAfrica = makeProviderMock(TERMINAL_AFRICA_CARRIER);
    registry = new LogisticsProviderRegistry(
      gigl as unknown as GiglLogisticsService,
      terminalAfrica as unknown as TerminalAfricaLogisticsService,
    );
    registry.onModuleInit();
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  // ── Detection rules ────────────────────────────────────────────────────────

  describe('detectCarrier()', () => {
    it('detects Terminal Africa tracking IDs by format', () => {
      expect(registry.detectCarrier('SH-123456789')).toBe(
        TERMINAL_AFRICA_CARRIER,
      );
      expect(registry.detectCarrier('SH-abc_123')).toBe(
        TERMINAL_AFRICA_CARRIER,
      );
      expect(registry.detectCarrier('sh-98765')).toBe(TERMINAL_AFRICA_CARRIER);
      expect(registry.detectCarrier('SH1')).toBe(TERMINAL_AFRICA_CARRIER);
      expect(registry.detectCarrier('  SH-42  ')).toBe(TERMINAL_AFRICA_CARRIER);
    });

    it('falls back to GIGL for non-Terminal-Africa tracking IDs', () => {
      expect(registry.detectCarrier('TRK-001')).toBe(DEFAULT_CARRIER);
      expect(registry.detectCarrier('1Z999AA10123456784')).toBe(
        DEFAULT_CARRIER,
      );
      expect(registry.detectCarrier('GIGL-EXPRESS-00001')).toBe(
        DEFAULT_CARRIER,
      );
      expect(registry.detectCarrier('SHIP-001')).toBe(DEFAULT_CARRIER);
    });
  });

  // ── Routing ───────────────────────────────────────────────────────────────

  describe('resolve()', () => {
    it('routes to GIGL when carrier is "GIGL"', () => {
      expect(registry.resolve(DEFAULT_CARRIER)).toBe(gigl);
    });

    it('routes to Terminal Africa when carrier is "TERMINAL_AFRICA"', () => {
      expect(registry.resolve(TERMINAL_AFRICA_CARRIER)).toBe(terminalAfrica);
    });

    it('routes silently to GIGL when carrier is null or undefined (pre-existing row)', () => {
      const warnSpy = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
      expect(registry.resolve(null)).toBe(gigl);
      expect(registry.resolve(undefined)).toBe(gigl);
      expect(warnSpy).not.toHaveBeenCalled();
    });

    it('logs a warning and falls back to GIGL when carrier is unknown', () => {
      const warnSpy = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
      expect(registry.resolve('UNKNOWN_CARRIER')).toBe(gigl);
      expect(warnSpy).toHaveBeenCalledWith(
        expect.stringContaining('UNKNOWN_CARRIER'),
      );
    });
  });

  // ── Delegation ────────────────────────────────────────────────────────────

  describe('getStatus()', () => {
    it('calls GIGL for GIGL shipments', async () => {
      await registry.getStatus(DEFAULT_CARRIER, 'TRK-001');
      expect(gigl.getStatus).toHaveBeenCalledWith('TRK-001');
      expect(terminalAfrica.getStatus).not.toHaveBeenCalled();
    });

    it('calls Terminal Africa for TERMINAL_AFRICA shipments', async () => {
      await registry.getStatus(TERMINAL_AFRICA_CARRIER, 'SH-100');
      expect(terminalAfrica.getStatus).toHaveBeenCalledWith('SH-100');
      expect(gigl.getStatus).not.toHaveBeenCalled();
    });

    it('falls back to GIGL when carrier is null', async () => {
      await registry.getStatus(null, 'TRK-002');
      expect(gigl.getStatus).toHaveBeenCalledWith('TRK-002');
    });

    it('falls back to GIGL with a warning when carrier is unknown', async () => {
      const warnSpy = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
      await registry.getStatus('OTHER', 'TRK-003');
      expect(gigl.getStatus).toHaveBeenCalledWith('TRK-003');
      expect(warnSpy).toHaveBeenCalled();
    });
  });

  describe('getTrackingDetails()', () => {
    it('calls GIGL for GIGL shipments', async () => {
      await registry.getTrackingDetails(DEFAULT_CARRIER, 'TRK-004');
      expect(gigl.getTrackingDetails).toHaveBeenCalledWith('TRK-004');
    });

    it('calls Terminal Africa for TERMINAL_AFRICA shipments', async () => {
      await registry.getTrackingDetails(TERMINAL_AFRICA_CARRIER, 'SH-200');
      expect(terminalAfrica.getTrackingDetails).toHaveBeenCalledWith('SH-200');
    });

    it('falls back to GIGL when carrier is null', async () => {
      await registry.getTrackingDetails(null, 'TRK-005');
      expect(gigl.getTrackingDetails).toHaveBeenCalledWith('TRK-005');
    });
  });

  // ── Constants ──────────────────────────────────────────────────────────────

  describe('constants', () => {
    it('exposes GIGL and TERMINAL_AFRICA in SUPPORTED_CARRIERS', () => {
      expect(DEFAULT_CARRIER).toBe('GIGL');
      expect(TERMINAL_AFRICA_CARRIER).toBe('TERMINAL_AFRICA');
      expect(SUPPORTED_CARRIERS).toEqual(['GIGL', 'TERMINAL_AFRICA']);
    });
  });
});
