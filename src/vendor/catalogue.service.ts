import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { CatalogueRepository, CatalogueItemRecord } from './catalogue.repository';
import { CreateCatalogueItemDto } from './dto/create-catalogue-item.dto';
import { UpdateCatalogueItemDto } from './dto/update-catalogue-item.dto';
import { CatalogueItemResponseDto } from './dto/catalogue-item-response.dto';

@Injectable()
export class CatalogueService {
  constructor(private readonly repository: CatalogueRepository) {}

  async create(
    vendorAddress: string,
    dto: CreateCatalogueItemDto,
  ): Promise<CatalogueItemResponseDto> {
    // Check for duplicate SKU
    const existing = await this.repository.findBySku(vendorAddress, dto.sku);
    if (existing) {
      throw new ConflictException(`SKU "${dto.sku}" already exists for this vendor`);
    }

    const item = await this.repository.create(
      vendorAddress,
      dto.name,
      dto.sku,
      dto.price,
      dto.currency,
      dto.description,
    );

    return this.toResponseDto(item);
  }

  async getById(id: string, vendorAddress: string): Promise<CatalogueItemResponseDto> {
    const item = await this.repository.findById(id, vendorAddress);
    if (!item) {
      throw new NotFoundException(`Catalogue item ${id} not found`);
    }
    return this.toResponseDto(item);
  }

  async getByIdPublic(id: string): Promise<CatalogueItemResponseDto> {
    const item = await this.repository.findByIdPublic(id);
    if (!item) {
      throw new NotFoundException(`Catalogue item ${id} not found`);
    }
    return this.toResponseDto(item);
  }

  async list(
    vendorAddress: string,
    page: number = 1,
    limit: number = 20,
  ): Promise<{
    items: CatalogueItemResponseDto[];
    total: number;
    page: number;
    limit: number;
  }> {
    if (page < 1) {
      throw new BadRequestException('Page must be at least 1');
    }
    if (limit < 1 || limit > 100) {
      throw new BadRequestException('Limit must be between 1 and 100');
    }

    const skip = (page - 1) * limit;
    const result = await this.repository.listByVendor(vendorAddress, skip, limit);

    return {
      items: result.items.map((item) => this.toResponseDto(item)),
      total: result.total,
      page,
      limit,
    };
  }

  async update(
    id: string,
    vendorAddress: string,
    dto: UpdateCatalogueItemDto,
  ): Promise<CatalogueItemResponseDto> {
    const existing = await this.repository.findById(id, vendorAddress);
    if (!existing) {
      throw new NotFoundException(`Catalogue item ${id} not found`);
    }

    // If SKU is being updated, check for duplicates
    if (dto.sku && dto.sku !== existing.sku) {
      const duplicate = await this.repository.findBySku(vendorAddress, dto.sku);
      if (duplicate) {
        throw new ConflictException(`SKU "${dto.sku}" already exists for this vendor`);
      }
    }

    const updated = await this.repository.update(id, vendorAddress, dto);
    return this.toResponseDto(updated);
  }

  async delete(id: string, vendorAddress: string): Promise<void> {
    const existing = await this.repository.findById(id, vendorAddress);
    if (!existing) {
      throw new NotFoundException(`Catalogue item ${id} not found`);
    }
    await this.repository.delete(id, vendorAddress);
  }

  private toResponseDto(item: CatalogueItemRecord): CatalogueItemResponseDto {
    return {
      id: item.id,
      name: item.name,
      sku: item.sku,
      price: item.price.toString(),
      currency: item.currency,
      description: item.description,
      active: item.active,
      createdAt: item.createdAt,
      updatedAt: item.updatedAt,
    };
  }
}
