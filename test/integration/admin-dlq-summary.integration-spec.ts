import { INestApplication } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from '../../src/app.module';
import { ConfigService } from '../../src/config/config.service';
import { PrismaService } from '../../src/prisma/prisma.service';
import { bearer } from '../auth-helper';

describe('GET /admin/dlq/summary', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let adminAuth: string;

  const ADMIN_ADDRESS = 'GBADMINSUMMARY0000000000000000000000000000000000000000';

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleFixture.createNestApplication();
    app.useGlobalPipes(
      new ValidationPipe({ whitelist: true, transform: true }),
    );
    await app.init();

    prisma = app.get(PrismaService);
    const adminAddress = app.get(ConfigService).get<string>('ADMIN_ADDRESS');
    adminAuth = bearer(adminAddress, { role: 'admin' });
  });

  beforeEach(async () => {
    await prisma.reset();
    await prisma.failedTransaction.createMany({
      data: [
        {
          operation: 'submitAutoRelease',
          escrowId: '11111111-1111-1111-1111-111111111111',
          errorMessage: 'Test error 1',
          attempts: 1,
          status: 'PENDING_REVIEW',
        },
        {
          operation: 'submitAutoRelease',
          escrowId: '22222222-2222-2222-2222-222222222222',
          errorMessage: 'Test error 2',
          attempts: 2,
          status: 'REPLAYED',
        },
        {
          operation: 'submitAutoRelease',
          escrowId: '33333333-3333-3333-3333-333333333333',
          errorMessage: 'Test error 3',
          attempts: 0,
          status: 'ABANDONED',
        },
      ],
    });
  });

  afterAll(async () => {
    await app?.close();
  });

  it('requires authentication', async () => {
    await request(app.getHttpServer())
      .get('/admin/dlq/summary')
      .expect(401);
  });

  it('forbids non-admin', async () => {
    await request(app.getHttpServer())
      .get('/admin/dlq/summary')
      .set('Authorization', bearer('GNONADMINVENDOR001'))
      .expect(403);
  });

  it('returns DLQ summary counts', async () => {
    const response = await request(app.getHttpServer())
      .get('/admin/dlq/summary')
      .set('Authorization', adminAuth)
      .expect(200);

    expect(response.body).toMatchObject({
      pendingReview: 1,
      replayed: 1,
      abandoned: 1,
      replaying: 0,
      total: 3,
    });
  });
});
