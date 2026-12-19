import { Type } from 'class-transformer';
import { IsEnum, IsInt, IsOptional, IsUUID, Max, Min } from 'class-validator';
import { VendorWebhookDeliveryStatus } from '@prisma/client';
export class VendorWebhookQueryDto {
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) page?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100) limit?: number;
  @IsOptional()
  @IsEnum(VendorWebhookDeliveryStatus)
  status?: VendorWebhookDeliveryStatus;
  @IsOptional() @IsUUID() escrowId?: string;
}
