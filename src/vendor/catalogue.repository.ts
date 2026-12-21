import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';

export interface CatalogueItemRecord {
  id: string;
  vendorAddress: string;
  name: string;
  sku: string;
  price: { toString(): string };
  currency: string;
  description: string | null;
  active: boolean;
  createdAt: Date;
  updatedAt: Date;
}

@Injectable()
export class CatalogueRepository {
  constructor(private readonly prisma: PrismaService) {}

  async findById(id: string, vendorAddress: string): Promise<CatalogueItemRecord | null> {
    return this.prisma.catalogueItem.findFirst({
      where: {
        id,
        vendorAddress,
      },
    }) as Promise<CatalogueItemRecord | null>;
  }

  async findBySku(vendorAddress: string, sku: string): Promise<CatalogueItemRecord | null> {
    return this.prisma.catalogueItem.findFirst({
      where: {
        vendorAddress,
        sku,
      },
    }) as Promise<CatalogueItemRecord | null>;
  }

  async findByIdPublic(id: string): Promise<CatalogueItemRecord | null> {
    return this.prisma.catalogueItem.findFirst({
      where: { id, active: true },
    }) as Promise<CatalogueItemRecord | null>;
  }

  async listByVendor(vendorAddress: string, skip: number, take: number) {
    const [items, total] = await Promise.all([
      this.prisma.catalogueItem.findMany({
        where: { vendorAddress },
        skip,
        take,
        orderBy: { createdAt: 'desc' },
      }),
      this.prisma.catalogueItem.count({
        where: { vendorAddress },
      }),
    ]);

    return {
      items: items as CatalogueItemRecord[],
      total,
    };
  }

  async create(
    vendorAddress: string,
    name: string,
    sku: string,
    price: string | number,
    currency: string,
    description?: string,
  ): Promise<CatalogueItemRecord> {
    return this.prisma.catalogueItem.create({
      data: {
        vendorAddress,
        name,
        sku,
        price,
        currency,
        description,
      },
    }) as Promise<CatalogueItemRecord>;
  }

  async update(
    id: string,
    vendorAddress: string,
    updates: Partial<{
      name: string;
      price: string | number;
      currency: string;
      description: string | null;
      active: boolean;
    }>,
  ): Promise<CatalogueItemRecord> {
    return this.prisma.catalogueItem.update({
      where: { id },
      data: {
        ...updates,
      },
    }) as Promise<CatalogueItemRecord>;
  }

  async delete(id: string, vendorAddress: string): Promise<void> {
    await this.prisma.catalogueItem.deleteMany({
      where: {
        id,
        vendorAddress,
      },
    });
  }
}
