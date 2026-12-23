import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';

@Injectable()
export class VendorExportRepository {
  constructor(private readonly prisma: PrismaService) {}

  findProfile(address: string): Promise<unknown | null> {
    return this.prisma.vendorProfile.findUnique({
      where: { address },
      include: { accountDetails: true, trackingSettings: true },
    });
  }

  findEscrows(address: string, cursor?: string): Promise<unknown[]> {
    return this.prisma.escrow.findMany({
      take: 100,
      ...(cursor ? { skip: 1, cursor: { id: cursor } } : {}),
      where: { vendorAddress: address },
      orderBy: { id: 'asc' },
    });
  }

  findDisputes(address: string, cursor?: string): Promise<unknown[]> {
    return this.prisma.dispute.findMany({
      take: 100,
      ...(cursor ? { skip: 1, cursor: { id: cursor } } : {}),
      where: { escrow: { vendorAddress: address } },
      orderBy: { id: 'asc' },
    });
  }

  findNotifications(address: string, cursor?: string): Promise<unknown[]> {
    return this.prisma.notification.findMany({
      take: 100,
      ...(cursor ? { skip: 1, cursor: { id: cursor } } : {}),
      where: { recipientAddress: address },
      orderBy: { id: 'asc' },
    });
  }
}
