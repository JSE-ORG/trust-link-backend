import {
  Inject,
  Injectable,
  Logger,
  Optional,
  OnModuleInit,
} from '@nestjs/common';
import { LogisticsService, TrackingDetails } from './logistics.service';
import { TerminalAfricaLogisticsService } from './terminal-africa/terminal-africa-logistics.service';

/**
 * Default carrier used when an escrow has no `carrier` stored (pre-existing
 * rows) or when auto-detection from the tracking ID does not match a known
 * pattern.
 */
export const DEFAULT_CARRIER = 'GIGL';

/** Carrier identifier for Terminal Africa shipments. */
export const TERMINAL_AFRICA_CARRIER = 'TERMINAL_AFRICA';

/** Registered carrier keys accepted by shipment endpoints. */
export const SUPPORTED_CARRIERS = [
  DEFAULT_CARRIER,
  TERMINAL_AFRICA_CARRIER,
] as const;

export type SupportedCarrier = (typeof SUPPORTED_CARRIERS)[number];

/** Minimal provider interface required by the registry. */
export type LogisticsProvider = Pick<
  LogisticsService,
  'getStatus' | 'getTrackingDetails'
>;

/**
 * Terminal Africa shipment IDs follow `SH-<id>` (e.g. `SH-123456789`) or
 * `SH<digits>` (e.g. `SH1`). Requiring either a hyphen or a digit immediately
 * after `SH` avoids false positives on generic prefixes such as `SHIP-001`.
 */
const TERMINAL_AFRICA_TRACKING_ID_PATTERN =
  /^SH(?:-[A-Za-z0-9_-]+|\d+[A-Za-z0-9_-]*)$/i;

/**
 * Registry that routes tracking calls to the correct logistics provider based
 * on an escrow's `carrier` column (issues #1146, #1291).
 */
@Injectable()
export class LogisticsProviderRegistry implements OnModuleInit {
  private readonly logger = new Logger(LogisticsProviderRegistry.name);
  private readonly providers = new Map<string, LogisticsProvider>();

  constructor(
    @Optional()
    @Inject(LogisticsService)
    private readonly giglService?: LogisticsService,
    @Optional()
    @Inject(TerminalAfricaLogisticsService)
    private readonly terminalAfricaService?: TerminalAfricaLogisticsService,
  ) {}

  /**
   * Registers built-in logistics carriers during module initialization.
   */
  onModuleInit(): void {
    if (this.giglService) {
      this.register(DEFAULT_CARRIER, this.giglService);
    }
    if (this.terminalAfricaService) {
      this.register(TERMINAL_AFRICA_CARRIER, this.terminalAfricaService);
    }
    if (this.providers.size === 0) {
      this.logger.warn('No logistics provider is registered.');
    }
  }

  /**
   * Registers a provider under a carrier name. Called during module
   * initialisation for built-in providers and may be called at runtime for
   * dynamically added ones.
   */
  register(carrier: string, service: LogisticsProvider): void {
    this.providers.set(carrier, service);
  }

  /**
   * Detects the carrier from the tracking ID format.
   *
   * Recognises Terminal Africa shipment IDs (`SH-...` / `SH<digits>`) and
   * falls back to {@link DEFAULT_CARRIER} for everything else.
   *
   * @param trackingId Carrier shipment or tracking ID.
   * @returns Detected carrier identifier string.
   */
  detectCarrier(trackingId: string): SupportedCarrier {
    const trimmed = trackingId.trim();
    if (TERMINAL_AFRICA_TRACKING_ID_PATTERN.test(trimmed)) {
      return TERMINAL_AFRICA_CARRIER;
    }
    return DEFAULT_CARRIER;
  }

  /**
   * Resolves the provider for a carrier.
   *
   * Stored rows with no carrier (`null` / `undefined`) silently use
   * {@link DEFAULT_CARRIER}. An unknown non-empty carrier logs a warning
   * before falling back to {@link DEFAULT_CARRIER}.
   */
  resolve(carrier: string | null | undefined): LogisticsProvider {
    if (carrier === null || carrier === undefined) {
      return this.providers.get(DEFAULT_CARRIER) ?? this.giglService!;
    }
    const provider = this.providers.get(carrier);
    if (provider) {
      return provider;
    }
    this.logger.warn(
      `Unknown logistics carrier "${carrier}", falling back to ${DEFAULT_CARRIER}.`,
    );
    return this.providers.get(DEFAULT_CARRIER) ?? this.giglService!;
  }

  /** Delegates `getStatus` to the provider registered for `carrier`. */
  async getStatus(
    carrier: string | null,
    trackingId: string,
  ): Promise<TrackingDetails> {
    return this.resolve(carrier).getStatus(trackingId);
  }

  /** Delegates `getTrackingDetails` to the provider registered for `carrier`. */
  async getTrackingDetails(
    carrier: string | null,
    trackingId: string,
  ): Promise<TrackingDetails> {
    return this.resolve(carrier).getTrackingDetails(trackingId);
  }
}
