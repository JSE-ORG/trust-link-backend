import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsIn, IsOptional } from 'class-validator';

/** Query string for `GET /escrow/:id/receipt`. */
export class EscrowReceiptQueryDto {
  @ApiPropertyOptional({
    description:
      'Response format. `json` (default) returns the receipt object; `html` returns a printable HTML page built from the same data.',
    enum: ['json', 'html'],
    default: 'json',
  })
  @IsOptional()
  @IsIn(['json', 'html'], {
    message: 'format must be one of: json, html',
  })
  format?: 'json' | 'html';
}
