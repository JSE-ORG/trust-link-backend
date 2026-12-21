import { ApiProperty } from '@nestjs/swagger';

export class AdminNoteResponseDto {
  @ApiProperty({ example: 'clxyz123' })
  id: string;

  @ApiProperty({ example: 'abc-def-123-456' })
  escrowId: string;

  @ApiProperty({ example: 'GADMIN...' })
  adminAddress: string;

  @ApiProperty({ example: 'Customer requested expedited shipping' })
  note: string;

  @ApiProperty({ example: '2026-12-23T10:00:00.000Z' })
  createdAt: Date;

  static fromRecord(record: {
    id: string;
    escrowId: string;
    adminAddress: string;
    note: string;
    createdAt: Date;
  }): AdminNoteResponseDto {
    const dto = new AdminNoteResponseDto();
    dto.id = record.id;
    dto.escrowId = record.escrowId;
    dto.adminAddress = record.adminAddress;
    dto.note = record.note;
    dto.createdAt = record.createdAt;
    return dto;
  }
}
