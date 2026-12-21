import { ApiProperty } from '@nestjs/swagger';

export class SearchResultDto {
  @ApiProperty({
    description: 'Result kind',
    enum: ['escrow', 'vendor', 'dispute'],
    example: 'escrow',
  })
  kind!: 'escrow' | 'vendor' | 'dispute';

  @ApiProperty({
    description: 'Result ID',
    example: '6f9619ff-8b86-d011-b42d-00cf4fc964ff',
  })
  id!: string;

  @ApiProperty({
    description: 'Short label describing the result',
    example: 'SKU-123: Sony Camera',
  })
  label!: string;
}

export class AdminSearchResponseDto {
  @ApiProperty({
    description: 'List of matching results',
    type: [SearchResultDto],
  })
  results!: SearchResultDto[];

  @ApiProperty({
    description: 'Total number of results found',
    example: 15,
  })
  total!: number;
}
