import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import {
  VendorProfileRecord,
  VendorTrackingSettingsRecord,
} from '../prisma/prisma.service';
import { CreateVendorProfileDto } from './dto/create-vendor-profile.dto';
import { UpdateVendorProfileDto } from './dto/update-vendor-profile.dto';
import { UpdateNotificationPreferencesDto } from './dto/update-notification-preferences.dto';
import { NotificationPreferencesResponseDto } from './dto/notification-preferences-response.dto';
import { VendorProfileRepository } from './vendor-profile.repository';
import { NotificationRepository } from '../notifications/notification.repository';
import { VendorNotificationsQueryDto } from './dto/vendor-notifications-query.dto';
import { TracingService } from '../tracing/tracing.service';
import {
  RESERVED_VENDOR_HANDLES,
  VENDOR_HANDLE_CHANGE_COOLDOWN_MS,
  VENDOR_PROFILE_PLACEHOLDER_DESCRIPTION,
} from './vendor-profile.constants';

@Injectable()
export class VendorProfileService {
  constructor(
    private readonly repository: VendorProfileRepository,
    private readonly tracing: TracingService,
    @Optional()
    private readonly notificationRepo?: NotificationRepository,
  ) {}

  /**
   * Runs `fn` inside a span named for the vendor operation.
   *
   * The vendor address is recorded as an attribute because it is the natural
   * key for these operations; nothing else from the request body is recorded,
   * so no profile or contact data reaches the trace.
   */
  private traced<T>(
    operation: string,
    address: string,
    fn: () => T | Promise<T>,
  ): Promise<T> {
    return this.tracing.withSpan(
      `vendor.${operation}`,
      {
        attributes: {
          'trustlink.vendor.address': address,
        },
      },
      fn,
    );
  }

  /**
   * Creates the vendor profile for `address`, failing with
   * `ConflictException` if one already exists.
   *
   * This is the strict "first registration" path — not idempotent, and not
   * safe to blindly retry after a success (the retry 409s). Callers that
   * want create-or-replace semantics should use {@link upsertProfile}.
   */
  async createProfile(
    address: string,
    dto: CreateVendorProfileDto,
  ): Promise<VendorProfileRecord> {
    return this.traced('profile.create', address, async () => {
      const existing = await this.repository.findByAddress(address);
      if (existing) {
        const isPlaceholder =
          existing.description === VENDOR_PROFILE_PLACEHOLDER_DESCRIPTION ||
          (existing.businessName === address && existing.description === null);
        if (isPlaceholder) {
          return this.repository.upsert(address, dto);
        }
        throw new ConflictException('Vendor profile already exists');
      }
      return this.repository.create(address, dto);
    });
  }

  /**
   * Creates the vendor profile for `address`, or replaces it if it already
   * exists. Unlike {@link createProfile} this never conflicts, so it is the
   * idempotent, retry-safe entry point.
   *
   * Takes a full `CreateVendorProfileDto` (not a partial), so an update
   * through this path overwrites the whole profile with the DTO's values
   * rather than patching individual fields — use {@link updateProfile} for a
   * partial change.
   */
  async upsertProfile(
    address: string,
    dto: CreateVendorProfileDto,
  ): Promise<VendorProfileRecord> {
    return this.traced('profile.upsert', address, () =>
      this.repository.upsert(address, dto),
    );
  }

  /**
   * Returns the vendor profile for `address`, throwing `NotFoundException`
   * when there is none. There is no nullable variant of this read — a
   * missing profile is always an error here.
   */
  async getProfile(address: string): Promise<VendorProfileRecord> {
    return this.traced('profile.get', address, async () => {
      const profile = await this.repository.findByAddress(address);
      if (!profile) {
        throw new NotFoundException('Vendor profile not found');
      }
      if (profile.description === VENDOR_PROFILE_PLACEHOLDER_DESCRIPTION) {
        return {
          ...profile,
          description: null,
        };
      }
      return profile;
    });
  }

  /**
   * Applies a partial update to an existing vendor profile.
   *
   * Two guards run before any write, in this order: (1) at least one field
   * on `dto` is defined, else `BadRequestException` ("No update fields
   * provided") — a PATCH with an empty body is rejected rather than treated
   * as a no-op; (2) the profile exists, else `NotFoundException`. Only the
   * defined keys of `dto` are sent to the repository; `undefined` keys are
   * left as-is on the stored record.
   */
  async updateProfile(
    address: string,
    dto: UpdateVendorProfileDto,
  ): Promise<VendorProfileRecord> {
    return this.traced('profile.update', address, async () => {
      const keys = Object.keys(dto).filter(
        (k) => (dto as Record<string, unknown>)[k] !== undefined,
      );
      if (keys.length === 0) {
        throw new BadRequestException('No update fields provided');
      }

      const existing = await this.repository.findByAddress(address);
      if (!existing) {
        throw new NotFoundException('Vendor profile not found');
      }

      // The handle is kept out of the generic update so it can only be written
      // through the reservation, cooldown and uniqueness checks below (#1425).
      const { handle, ...fields } = dto;
      if (handle === undefined || handle === existing.handle) {
        return this.repository.update(address, fields);
      }

      await this.assertHandleCanChange(address, existing, handle);
      return this.repository.update(
        address,
        { ...fields, handle },
        new Date(),
      );
    });
  }

  /**
   * Checks that the vendor at `address` may move to `handle` (#1425).
   *
   * A reserved name is a 400, because it is never available to anyone. A
   * handle changed within the last 30 days is a 409, and so is a handle that
   * another vendor already holds. The first time a vendor sets a handle there
   * is no cooldown.
   */
  private async assertHandleCanChange(
    address: string,
    existing: VendorProfileRecord,
    handle: string,
  ): Promise<void> {
    if (RESERVED_VENDOR_HANDLES.has(handle)) {
      throw new BadRequestException('This handle is reserved');
    }

    if (existing.handle && existing.handleChangedAt) {
      const sinceChange =
        Date.now() - new Date(existing.handleChangedAt).getTime();
      if (sinceChange < VENDOR_HANDLE_CHANGE_COOLDOWN_MS) {
        throw new ConflictException(
          'Handle can only be changed once every 30 days',
        );
      }
    }

    const holder = await this.repository.findByHandle(handle);
    if (holder && holder.address !== address) {
      throw new ConflictException('Handle is already taken');
    }
  }

  /**
   * Updates the vendor's notification preferences (the tracking-settings
   * side of the profile), returning the resulting `trackingSettings`.
   *
   * Same two-guard order as {@link updateProfile}: an all-`undefined` `dto`
   * throws `BadRequestException`, then a missing profile throws
   * `NotFoundException`. The underlying repository call creates the tracking
   * settings row if the profile has none yet, so a first-time preference set
   * succeeds without a separate create step.
   */
  async updateNotificationPreferences(
    address: string,
    dto: UpdateNotificationPreferencesDto,
  ): Promise<{ trackingSettings: VendorTrackingSettingsRecord }> {
    return this.traced('profile.notify_prefs.update', address, async () => {
      const keys = Object.keys(dto).filter(
        (k) => (dto as Record<string, unknown>)[k] !== undefined,
      );
      if (keys.length === 0) {
        throw new BadRequestException(
          'No notification preference fields provided',
        );
      }

      const existing = await this.repository.findByAddress(address);
      if (!existing) {
        throw new NotFoundException('Vendor profile not found');
      }

      return this.repository.updateNotificationPreferences(address, dto);
    });
  }

  /**
   * Returns the vendor's effective notification preferences: stored values
   * where set, platform defaults where not.
   *
   * The response is always fully populated — a vendor with no tracking
   * settings row still gets a complete object of defaults rather than
   * `null`/partial. Unlike {@link updateNotificationPreferences} this does
   * not require the profile to exist and does not throw for a missing one;
   * it is a safe read for rendering a settings screen.
   */
  async getNotificationPreferences(
    address: string,
  ): Promise<NotificationPreferencesResponseDto> {
    return this.traced('profile.notify_prefs.get', address, () =>
      this.repository.findNotificationPreferences(address),
    );
  }

  /**
   * Returns a paginated history of notifications sent for the vendor's escrows.
   * Field allowlist is enforced: recipientAddress, message, and lastError are never returned.
   */
  async getNotificationHistory(
    address: string,
    query?: VendorNotificationsQueryDto,
  ): ReturnType<NotificationRepository['findVendorHistory']> {
    if (!this.notificationRepo) {
      throw new Error('NotificationRepository is not configured');
    }
    return this.traced('notifications.history', address, () =>
      this.notificationRepo!.findVendorHistory(address, query),
    );
  }
}
