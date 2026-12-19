import { Injectable } from '@nestjs/common';
import { DisputeMessage as PrismaDisputeMessage } from '@prisma/client';
import {
  DisputeMessageRecord,
  DisputeParticipantRole,
  PrismaService,
} from '../prisma/prisma.service';

function toDisputeMessageRecord(
  row: PrismaDisputeMessage,
): DisputeMessageRecord {
  return { ...row, authorRole: row.authorRole as DisputeParticipantRole };
}

/** Persistence for dispute thread messages (#1395). */
@Injectable()
export class DisputeMessageRepository {
  constructor(private readonly prisma: PrismaService) {}

  /** Appends a message to a dispute thread. */
  create(data: {
    disputeId: string;
    authorAddress: string;
    authorRole: DisputeParticipantRole;
    body: string;
  }): Promise<DisputeMessageRecord> {
    return this.prisma.disputeMessage
      .create({ data })
      .then(toDisputeMessageRecord);
  }

  /** Returns a thread's messages, oldest first, capped at `take`. */
  findByDispute(
    disputeId: string,
    take: number,
  ): Promise<DisputeMessageRecord[]> {
    return this.prisma.disputeMessage
      .findMany({
        where: { disputeId },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        take,
      })
      .then((rows) => rows.map(toDisputeMessageRecord));
  }
}
