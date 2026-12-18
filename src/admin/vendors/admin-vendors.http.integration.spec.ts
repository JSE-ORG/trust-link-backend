import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from '../../app.module';
import { ConfigService } from '../../config/config.service';
import { PrismaService } from '../../prisma/prisma.service';
import { bearer } from '../../../test/auth-helper';
import { ensureVendors } from '../../../test/prisma-helpers';

const KNOWN_VENDOR = 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5';
const UNKNOWN_VENDOR =
  'GCAZXYRJ74UB6TWEJUAOMJCNKF46IJWCI5MTBWDMQAKBX6Z6JUW5M5X2';

describe('GET /admin/vendors/:address/analytics[/chart] (#1312, #1316)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let auth: string;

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
    auth = bearer(app.get(ConfigService).get('ADMIN_ADDRESS'), {
      role: 'admin',
    });
  });

  beforeEach(async () => {
    await prisma.reset();
    await ensureVendors(prisma, KNOWN_VENDOR);
  });

  afterAll(async () => {
    await prisma.reset();
    await prisma.$disconnect();
    await app.close();
  });

  it.each(['/analytics', '/analytics/chart'])(
    'returns 400 for a malformed address on %s',
    async (suffix) => {
      await request(app.getHttpServer())
        .get(`/admin/vendors/not-an-address${suffix}`)
        .set('Authorization', auth)
        .expect(400);
    },
  );

  it.each(['/analytics', '/analytics/chart'])(
    'returns 404 for a valid but unknown address on %s',
    async (suffix) => {
      await request(app.getHttpServer())
        .get(`/admin/vendors/${UNKNOWN_VENDOR}${suffix}`)
        .set('Authorization', auth)
        .expect(404);
    },
  );

  it('accepts a from/to range on analytics', async () => {
    await request(app.getHttpServer())
      .get(
        `/admin/vendors/${KNOWN_VENDOR}/analytics?from=2026-10-01&to=2026-10-31`,
      )
      .set('Authorization', auth)
      .expect(200);
  });

  it('returns 400 for a reversed range on analytics', async () => {
    await request(app.getHttpServer())
      .get(
        `/admin/vendors/${KNOWN_VENDOR}/analytics?from=2026-10-31&to=2026-10-01`,
      )
      .set('Authorization', auth)
      .expect(400);
  });
});
