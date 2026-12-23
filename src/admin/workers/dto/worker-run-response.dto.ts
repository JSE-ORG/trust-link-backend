import { ApiProperty } from '@nestjs/swagger';

/** Returned with 202 when an admin starts a worker cycle (#1424). */
export class WorkerRunResponseDto {
  @ApiProperty({
    description: 'The worker that was started.',
    enum: ['auto-release', 'tracking-poll'],
    example: 'auto-release',
  })
  worker!: string;

  @ApiProperty({
    description:
      'STARTED once the cycle has been kicked off. The cycle itself runs in the background.',
    example: 'STARTED',
  })
  status!: 'STARTED';
}
