import {
  Body,
  Controller,
  Get,
  Logger,
  NotFoundException,
  Param,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiParam,
  ApiQuery,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { THROTTLE_WINDOW_MS } from '../common/security/throttle.config';
import type { PaginatedEnvelope } from '../common/pagination/pagination.helper';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import type { AuthUser } from '../auth/auth-user';
import { JwtGuard } from '../auth/guards/jwt.guard';
import { AdminGuard } from '../admin/guards/admin.guard';
import { StressTestService } from './stress-test.service';
import { StressTestConfigDto } from './dto/stress-test-config.dto';
import type { StressTestResult } from './interfaces/stress-test-result.interface';
import { StressTestResultDto } from './dto/stress-test-result.dto';
import { AuditLogService } from '../audit-log/audit-log.service';

@ApiTags('Stress Test')
@ApiBearerAuth()
@Controller('stress-test')
@UseGuards(JwtGuard, AdminGuard)
export class StressTestController {
  private readonly logger = new Logger(StressTestController.name);

  constructor(
    private readonly stressTestService: StressTestService,
    private readonly auditLog?: AuditLogService,
  ) {}

  /**
   * Starts a new load/stress test run based on the provided configuration.
   *
   * @param config Stress test execution parameters and simulated profiles.
   * @param admin Authenticated admin user initiating the test.
   * @returns Stress test result summary including metrics and transaction outcomes.
   * @throws BadRequestException if test configuration fails validation.
   * @throws UnauthorizedException if authentication token is missing or invalid.
   * @throws ForbiddenException if caller is not an admin.
   */
  @ApiOperation({ summary: 'Start a new stress test run' })
  @ApiResponse({
    status: 200,
    description: 'Stress test execution started.',
    type: StressTestResultDto,
  })
  @ApiResponse({
    status: 400,
    description: 'Invalid stress test configuration.',
  })
  @ApiResponse({ status: 401, description: 'Unauthorized.' })
  @ApiResponse({ status: 403, description: 'Admin access required.' })
  @ApiResponse({ status: 429, description: 'Too many requests.' })
  @ApiResponse({ status: 500, description: 'Internal server error.' })
  @Throttle({ default: { limit: 10, ttl: THROTTLE_WINDOW_MS } })
  @Post()
  async runStressTest(
    @Body() config: StressTestConfigDto,
    @CurrentUser() admin?: AuthUser,
  ): Promise<StressTestResult> {
    this.logger.log(`Received stress test request: ${config.testName}`);

    // Issue #1052: Audit before starting the run, keyed by generated testId and real profile count
    const testId = this.stressTestService.generateTestId();
    const adminAddress = admin?.address ?? 'unknown';

    if (this.auditLog) {
      await this.auditLog.append({
        action: 'STRESS_TEST_STARTED',
        adminAddress,
        entityType: 'stress_test',
        entityId: testId,
        details: {
          testName: config.testName,
          profileCount: config.profiles?.length ?? 0,
        },
      });
    }

    const result = await this.stressTestService.runStressTest(config, testId);
    return result;
  }

  /**
   * Retrieves status and metrics of a currently running stress test.
   *
   * @param testId Unique identifier of the active stress test run.
   * @returns Current state and execution metrics of the stress test.
   * @throws NotFoundException if the testId is not found.
   * @throws UnauthorizedException if authentication token is missing or invalid.
   * @throws ForbiddenException if caller is not an admin.
   */
  @ApiOperation({ summary: 'Get the status of a single active stress test' })
  @ApiResponse({
    status: 200,
    description: 'Active stress test status returned.',
    type: StressTestResultDto,
  })
  @ApiResponse({ status: 404, description: 'Stress test not found.' })
  @ApiResponse({ status: 401, description: 'Unauthorized.' })
  @ApiResponse({ status: 403, description: 'Admin access required.' })
  @ApiResponse({ status: 429, description: 'Too many requests.' })
  @ApiResponse({ status: 500, description: 'Internal server error.' })
  @ApiParam({ name: 'testId', example: 'stress-test-2026-07-29' })
  @Throttle({ default: { limit: 30, ttl: THROTTLE_WINDOW_MS } })
  @Get('active/:testId')
  getActiveTest(@Param('testId') testId: string): StressTestResult {
    const result = this.stressTestService.getActiveTest(testId);
    if (!result) {
      throw new NotFoundException(`Stress test with id "${testId}" not found`);
    }
    return result;
  }

  /**
   * Lists all stress tests currently executing.
   *
   * @returns Array of active stress test results.
   * @throws UnauthorizedException if authentication token is missing or invalid.
   * @throws ForbiddenException if caller is not an admin.
   */
  @ApiOperation({ summary: 'List all currently active stress tests' })
  @ApiResponse({
    status: 200,
    description: 'Active stress tests returned.',
    type: [StressTestResultDto],
  })
  @ApiResponse({ status: 401, description: 'Unauthorized.' })
  @ApiResponse({ status: 403, description: 'Admin access required.' })
  @ApiResponse({ status: 429, description: 'Too many requests.' })
  @ApiResponse({ status: 500, description: 'Internal server error.' })
  @Throttle({ default: { limit: 30, ttl: THROTTLE_WINDOW_MS } })
  @Get('active')
  getAllActiveTests(): StressTestResult[] {
    return this.stressTestService.getAllActiveTests();
  }

  @ApiOperation({ summary: 'List completed stress test runs' })
  @ApiQuery({ name: 'page', required: false, example: 1 })
  @ApiQuery({ name: 'limit', required: false, example: 20 })
  @ApiResponse({
    status: 200,
    description: 'Paginated stress test history returned.',
  })
  @ApiResponse({ status: 429, description: 'Too many requests.' })
  @Throttle({ default: { limit: 30, ttl: THROTTLE_WINDOW_MS } })
  @Get()
  listCompleted(
    @Query('page') page?: string,
    @Query('limit') limit?: string,
  ): Promise<PaginatedEnvelope<StressTestResult>> {
    const parsedPage = page ? Number.parseInt(page, 10) : 1;
    const parsedLimit = limit ? Number.parseInt(limit, 10) : 20;
    return this.stressTestService.getCompletedTests(
      Number.isFinite(parsedPage) ? parsedPage : 1,
      Number.isFinite(parsedLimit) ? parsedLimit : 20,
    );
  }

  @ApiOperation({ summary: 'Get a stress test run by id' })
  @ApiParam({ name: 'testId', example: 'test_2026-11-21_1' })
  @ApiResponse({
    status: 200,
    description: 'Stress test run returned.',
    type: StressTestResultDto,
  })
  @ApiResponse({ status: 404, description: 'Stress test not found.' })
  @ApiResponse({ status: 429, description: 'Too many requests.' })
  @Throttle({ default: { limit: 30, ttl: THROTTLE_WINDOW_MS } })
  @Get(':testId')
  async getTest(@Param('testId') testId: string): Promise<StressTestResult> {
    const result = await this.stressTestService.getTest(testId);
    if (!result) {
      throw new NotFoundException(`Stress test with id "${testId}" not found`);
    }
    return result;
  }
}
