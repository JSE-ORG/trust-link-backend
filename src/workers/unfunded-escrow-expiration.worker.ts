import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { ConfigService } from '../config/config.service';
import { EscrowRepository } from '../escrow/escrow.repository';
import { NotificationsService } from '../notifications/notifications.service';
import { WebhooksService } from '../vendor-webhooks/webhooks.service';
import type { EscrowRecord } from '../prisma/prisma.service';

@Injectable()
export class UnfundedEscrowExpirationWorker {
  private readonly logger = new Logger(UnfundedEscrowExpirationWorker.name);
  private readonly batchSize = 100;

  constructor(
    private readonly configService: ConfigService,
    private readonly escrowRepository: EscrowRepository,
    private readonly notificationsService: NotificationsService,
    private readonly webhooksService: WebhooksService,
  ) {}

  @Cron(CronExpression.EVERY_DAY_AT_MIDNIGHT)
  async expireUnfundedEscrows(): Promise<void> {
    try {
      const ttlDays = this.configService.get('UNFUNDED_ESCROW_TTL_DAYS') || 14;
      const expirationDate = new Date();
      expirationDate.setDate(expirationDate.getDate() - ttlDays);

      this.logger.log(
        `Starting unfunded escrow expiration (TTL: ${ttlDays} days, cutoff: ${expirationDate.toISOString()})`,
      );

      let totalExpired = 0;
      let totalSkipped = 0;

      while (true) {
        const escrows = await this.escrowRepository.findMany({
          where: {
            state: 'CREATED',
            contractEscrowId: null,
            createdAt: { lt: expirationDate },
          },
          take: this.batchSize,
          orderBy: { createdAt: 'asc' },
        });

        if (escrows.length === 0) {
          break;
        }

        for (const escrow of escrows) {
          try {
            const result = await this.escrowRepository.markCancelled(
              escrow.id,
              'CREATED',
            );

            if (result.changed) {
              const cancelled = result.record!;
              this.logger.log(
                `Expired unfunded escrow ${escrow.id} (created ${escrow.createdAt.toISOString()})`,
              );

              this.notificationsService
                .notifyCancelled(cancelled)
                .catch((err) =>
                  this.logger.error(
                    `Failed to notify cancellation for escrow ${escrow.id}`,
                    err,
                  ),
                );

              this.webhooksService
                ?.dispatchEscrowEvent(
                  cancelled.vendorAddress,
                  'CANCELLED',
                  cancelled,
                )
                .catch((err) =>
                  this.logger.error('dispatchEscrowEvent failed', err),
                );

              totalExpired++;
            } else {
              this.logger.warn(
                `Could not expire escrow ${escrow.id}; state changed to ${result.record?.state}`,
              );
              totalSkipped++;
            }
          } catch (error) {
            this.logger.error(
              `Failed to expire escrow ${escrow.id}: ${error instanceof Error ? error.message : String(error)}`,
              error,
            );
            totalSkipped++;
          }
        }
      }

      this.logger.log(
        `Unfunded escrow expiration complete: ${totalExpired} expired, ${totalSkipped} skipped`,
      );
    } catch (error) {
      this.logger.error(
        `Unfunded escrow expiration job failed: ${error instanceof Error ? error.message : String(error)}`,
        error,
      );
    }
  }
}
