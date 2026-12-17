import { NotFoundException } from '@nestjs/common';
import type { HttpService } from '@nestjs/axios';
import type { ConfigService } from '../config/config.service';
import { StressTestController } from './stress-test.controller';
import { StressTestService } from './stress-test.service';
import type { StressTestRepository } from './stress-test.repository';
import type { StressTestResult } from './interfaces/stress-test-result.interface';

function makeResult(testId: string, startTime: number): StressTestResult {
  return {
    testId,
    testName: `Test ${testId}`,
    startTime,
    endTime: startTime + 100,
    duration: 100,
    profileResults: [],
    overallMetrics: {
      totalRequests: 0,
      successfulRequests: 0,
      failedRequests: 0,
      averageResponseTime: 0,
      overallErrorRate: 0,
      overallThroughput: 0,
    },
    alerts: [],
    status: 'COMPLETED',
  };
}

describe('StressTest history, paging, and repository', () => {
  const httpService = {} as unknown as HttpService;
  const configService = { port: 3000 } as unknown as ConfigService;

  it('pages completed runs newest first and caps limit at 100', async () => {
    const saved: StressTestResult[] = [
      makeResult('t1', 1000),
      makeResult('t2', 2000),
      makeResult('t3', 3000),
    ];
    const repository = {
      save: jest.fn(),
      findByTestId: jest.fn(),
      findPage: jest.fn(async (skip: number, take: number) => ({
        items: [...saved]
          .sort((a, b) => b.startTime - a.startTime)
          .slice(skip, skip + take),
        total: saved.length,
      })),
    } as unknown as StressTestRepository;

    const service = new StressTestService(
      httpService,
      configService,
      repository,
    );
    const controller = new StressTestController(service);

    const page1 = await controller.listCompleted('1', '2');
    expect(page1.data.map((r) => r.testId)).toEqual(['t3', 't2']);
    expect(page1.total).toBe(3);
    expect(page1.page).toBe(1);
    expect(page1.limit).toBe(2);

    await controller.listCompleted('1', '500');
    expect(repository.findPage).toHaveBeenLastCalledWith(0, 100);
  });

  it('throws 404 when getTest does not find a run', async () => {
    const repository = {
      save: jest.fn(),
      findByTestId: jest.fn().mockResolvedValue(undefined),
      findPage: jest.fn(),
    } as unknown as StressTestRepository;

    const service = new StressTestService(
      httpService,
      configService,
      repository,
    );
    const controller = new StressTestController(service);

    await expect(controller.getTest('missing')).rejects.toThrow(
      NotFoundException,
    );
  });

  it('handles runStressTest failure, persistResult via repository, and empty overallMetrics', async () => {
    const repository = {
      save: jest.fn().mockResolvedValue(undefined),
      findByTestId: jest.fn(),
      findPage: jest.fn(),
    } as unknown as StressTestRepository;

    const service = new StressTestService(
      httpService,
      configService,
      repository,
    );

    const emptyResult = await service.runStressTest(
      { testName: 'empty', profiles: [] },
      'empty-1',
    );
    expect(emptyResult.status).toBe('COMPLETED');
    expect(emptyResult.overallMetrics.totalRequests).toBe(0);
    expect(repository.save).toHaveBeenCalledWith(emptyResult);

    jest
      .spyOn(
        service as unknown as { executeProfile: () => Promise<never> },
        'executeProfile',
      )
      .mockRejectedValueOnce(new Error('boom'));

    const failedResult = await service.runStressTest(
      {
        testName: 'failing',
        profiles: [{} as unknown as never],
      },
      'fail-1',
    );
    expect(failedResult.status).toBe('FAILED');
    expect(repository.save).toHaveBeenCalledWith(failedResult);
  });
});
