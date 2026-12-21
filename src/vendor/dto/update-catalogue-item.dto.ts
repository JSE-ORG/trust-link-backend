import { PartialType } from '@nestjs/swagger';
import { CreateCatalogueItemDto } from './create-catalogue-item.dto';
import { IsBoolean, IsOptional } from 'class-validator';
import { ApiPropertyOptional } from '@nestjs/swagger';

export class UpdateCatalogueItemDto extends PartialType(CreateCatalogueItemDto) {
  @ApiPropertyOptional({
    description: 'Whether the item is available for purchase',
    example: true,
  })
  @IsOptional()
  @IsBoolean()
  active?: boolean;
}
