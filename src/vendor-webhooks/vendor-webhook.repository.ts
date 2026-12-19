import { Injectable } from '@nestjs/common';
import {
  Prisma,
  VendorTrackingSettings,
  VendorWebhookDelivery,
  VendorWebhookDeliveryStatus,
} from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import {
  buildPaginatedEnvelope,
  PaginatedEnvelope,
} from '../common/pagination/pagination.helper';

export type VendorWebhookDeliveryRow = VendorWebhookDelivery;

@Injectable()
export class VendorWebhookRepository {
  constructor(private readonly prisma: PrismaService) {}

  findSettings(vendorAddress: string): Promise<VendorTrackingSettings | null> {
    return this.prisma.vendorTrackingSettings.findUnique({
      where: { vendorAddress },
    });
  }

  create(
    data: Prisma.VendorWebhookDeliveryCreateInput,
  ): Promise<VendorWebhookDeliveryRow> {
    return this.prisma.vendorWebhookDelivery.create({ data });
  }

  update(
    id: string,
    data: Prisma.VendorWebhookDeliveryUpdateInput,
  ): Promise<VendorWebhookDeliveryRow> {
    return this.prisma.vendorWebhookDelivery.update({ where: { id }, data });
  }

  async findDue(now: Date, limit = 50): Promise<VendorWebhookDeliveryRow[]> {
    return this.prisma.vendorWebhookDelivery.findMany({
      where: {
        status: VendorWebhookDeliveryStatus.PENDING,
        nextAttemptAt: { lte: now },
      },
      orderBy: { nextAttemptAt: 'asc' },
      take: limit,
    });
  }

  async list(
    vendorAddress: string,
    params: {
      page?: number;
      limit?: number;
      status?: VendorWebhookDeliveryStatus;
      escrowId?: string;
    },
  ): Promise<PaginatedEnvelope<VendorWebhookDeliveryRow>> {
    const page = Math.max(1, params.page ?? 1);
    const limit = Math.max(1, Math.min(100, params.limit ?? 20));
    const where: Prisma.VendorWebhookDeliveryWhereInput = {
      vendorAddress,
      ...(params.status && { status: params.status }),
      ...(params.escrowId && { escrowId: params.escrowId }),
    };
    const [data, total] = await Promise.all([
      this.prisma.vendorWebhookDelivery.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * limit,
        take: limit,
      }),
      this.prisma.vendorWebhookDelivery.count({ where }),
    ]);
    return buildPaginatedEnvelope(data, total, page, limit);
  }

  /**
   * A delivery owned by `vendorAddress`, or null. Scoping by vendor in the
   * query makes another vendor's delivery indistinguishable from an unknown
   * id (#1376).
   */
  findForVendor(
    id: string,
    vendorAddress: string,
  ): Promise<VendorWebhookDeliveryRow | null> {
    return this.prisma.vendorWebhookDelivery.findFirst({
      where: { id, vendorAddress },
    });
  }

  prune(before: Date): Promise<Prisma.BatchPayload> {
    return this.prisma.vendorWebhookDelivery.deleteMany({
      where: { createdAt: { lt: before } },
    });
  }
}
