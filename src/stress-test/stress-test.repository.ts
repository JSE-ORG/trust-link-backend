import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import type { StressTestResult } from './interfaces/stress-test-result.interface';

export interface StressTestPage {
  items: StressTestResult[];
  total: number;
}

@Injectable()
export class StressTestRepository {
  constructor(private readonly prisma: PrismaService) {}

  async save(result: StressTestResult): Promise<void> {
    await this.prisma.stressTestRun.upsert({
      where: { testId: result.testId },
      create: {
        testId: result.testId,
        testName: result.testName,
        status: result.status,
        result: result as unknown as Prisma.InputJsonValue,
        startedAt: new Date(result.startTime),
        completedAt: result.endTime ? new Date(result.endTime) : null,
      },
      update: {
        testName: result.testName,
        status: result.status,
        result: result as unknown as Prisma.InputJsonValue,
        completedAt: result.endTime ? new Date(result.endTime) : null,
      },
    });
  }

  async findByTestId(testId: string): Promise<StressTestResult | undefined> {
    const row = await this.prisma.stressTestRun.findUnique({
      where: { testId },
    });
    return row?.result as unknown as StressTestResult | undefined;
  }

  async findPage(skip: number, take: number): Promise<StressTestPage> {
    const [rows, total] = await Promise.all([
      this.prisma.stressTestRun.findMany({
        orderBy: { createdAt: 'desc' },
        skip,
        take,
      }),
      this.prisma.stressTestRun.count(),
    ]);

    return {
      items: rows.map((row) => row.result as unknown as StressTestResult),
      total,
    };
  }
}
