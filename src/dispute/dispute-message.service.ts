import {
  BadRequestException,
  ConflictException,
  Injectable,
} from '@nestjs/common';
import { sanitizeString } from '../common/sanitization/sanitize.util';
import {
  DisputeMessageRecord,
  DisputeParticipantRole,
  DisputeRecord,
} from '../prisma/prisma.service';
import { DisputeMessageRepository } from './dispute-message.repository';
import { DisputeRepository } from './dispute.repository';

/** At most one message notification per thread in this window (#1395). */
export const DISPUTE_MESSAGE_NOTIFY_WINDOW_MS = 10 * 60 * 1000;

/** Upper bound on messages returned for one thread. */
export const DISPUTE_THREAD_MAX_MESSAGES = 500;

const PARTICIPANT_ROLES: readonly DisputeParticipantRole[] = [
  'BUYER',
  'VENDOR',
  'ADMIN',
];

/** Statuses in which a dispute still accepts messages. */
const OPEN_STATUSES = new Set<string>(['OPEN', 'UNDER_REVIEW']);

export interface PostedDisputeMessage {
  message: DisputeMessageRecord;
  /**
   * Participants to notify about this message. Empty when the thread was
   * already notified within {@link DISPUTE_MESSAGE_NOTIFY_WINDOW_MS}.
   */
  notify: DisputeParticipantRole[];
}

/**
 * Dispute thread logic shared by the party and admin endpoints (#1395).
 *
 * Callers authorise the author and load the dispute; this service enforces
 * that the thread is still open, stores the message and decides whether the
 * other participants should be notified. Sending the notification is left to
 * the caller, which already has the escrow record and NotificationsService.
 */
@Injectable()
export class DisputeMessageService {
  constructor(
    private readonly disputeRepository: DisputeRepository,
    private readonly messageRepository: DisputeMessageRepository,
  ) {}

  /**
   * Adds a message to the dispute's thread.
   *
   * @throws ConflictException if the dispute is no longer OPEN or UNDER_REVIEW.
   * @throws BadRequestException if nothing is left of the body once sanitised.
   */
  async post(
    dispute: DisputeRecord,
    author: { address: string; role: DisputeParticipantRole },
    body: string,
    now: Date = new Date(),
  ): Promise<PostedDisputeMessage> {
    if (!OPEN_STATUSES.has(dispute.status)) {
      throw new ConflictException(
        `Dispute is ${dispute.status}; the message thread is closed`,
      );
    }

    // The global pipe already sanitises request bodies; this keeps the
    // guarantee for any other caller and drops surrounding whitespace.
    const text = sanitizeString(body).trim();
    if (!text) {
      throw new BadRequestException('Message body must not be empty');
    }

    const message = await this.messageRepository.create({
      disputeId: dispute.id,
      authorAddress: author.address,
      authorRole: author.role,
      body: text,
    });

    const claimed = await this.disputeRepository.claimMessageNotification(
      dispute.id,
      now,
      DISPUTE_MESSAGE_NOTIFY_WINDOW_MS,
    );

    return {
      message,
      notify: claimed
        ? PARTICIPANT_ROLES.filter((role) => role !== author.role)
        : [],
    };
  }

  /** Returns the dispute's messages, oldest first. */
  list(disputeId: string): Promise<DisputeMessageRecord[]> {
    return this.messageRepository.findByDispute(
      disputeId,
      DISPUTE_THREAD_MAX_MESSAGES,
    );
  }
}
