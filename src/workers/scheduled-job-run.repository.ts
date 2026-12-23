import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';

@Injectable()
export class ScheduledJobRunRepository {
  constructor(private readonly prisma: PrismaService) {}

  async tryAcquire(jobName: string, periodKey: string): Promise<boolean> {
    try {
      await this.prisma.scheduledJobRun.create({ data: { jobName, periodKey } });
      return true;
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
        return false;
      }
      throw e;
    }
  }
}
