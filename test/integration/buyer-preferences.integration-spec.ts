import { Test, TestingModule } from '@nestjs/testing';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import * as request from 'supertest';
import { PrismaService } from '../../src/prisma/prisma.service';
import { AppModule } from '../../src/app.module';
import { bearer } from '../auth-helper';

describe('Buyer Notification Preferences (Integration)', () => {
  let app: INestApplication;
  let prisma: PrismaService;

  const BUYER_ADDRESS = 'GBBUYER12345678901234567890ABCDEFGHIJKLMNOPQ';

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleFixture.createNestApplication();
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
    await app.init();

    prisma = moduleFixture.get<PrismaService>(PrismaService);
  });

  afterAll(async () => {
    await prisma.buyerPreferences.deleteMany();
    await prisma.$disconnect();
    await app.close();
  });

  describe('GET /buyer/notification-preferences', () => {
    it('should return default preferences for new buyer', async () => {
      const response = await request(app.getHttpServer())
        .get('/buyer/notification-preferences')
        .set('Authorization', bearer(BUYER_ADDRESS))
        .expect(200);

      expect(response.body).toMatchObject({
        buyerAddress: BUYER_ADDRESS,
        channels: ['EMAIL', 'SMS'],
        mutedNotifications: [],
      });
    });
  });

  describe('PATCH /buyer/notification-preferences', () => {
    it('should update preferences', async () => {
      const response = await request(app.getHttpServer())
        .patch('/buyer/notification-preferences')
        .set('Authorization', bearer(BUYER_ADDRESS))
        .send({
          channels: ['EMAIL'],
          mutedNotifications: ['SHIPPED', 'DELIVERED'],
        })
        .expect(200);

      expect(response.body).toMatchObject({
        buyerAddress: BUYER_ADDRESS,
        channels: ['EMAIL'],
        mutedNotifications: ['SHIPPED', 'DELIVERED'],
      });
    });

    it('should filter out DISPUTED and REFUNDED from muted notifications', async () => {
      const response = await request(app.getHttpServer())
        .patch('/buyer/notification-preferences')
        .set('Authorization', bearer(BUYER_ADDRESS))
        .send({
          channels: ['EMAIL', 'SMS'],
          mutedNotifications: ['SHIPPED', 'DISPUTED', 'REFUNDED', 'DELIVERED'],
        })
        .expect(200);

      // DISPUTED and REFUNDED should be filtered out
      expect(response.body.mutedNotifications).toEqual(
        expect.arrayContaining(['SHIPPED', 'DELIVERED']),
      );
      expect(response.body.mutedNotifications).not.toContain('DISPUTED');
      expect(response.body.mutedNotifications).not.toContain('REFUNDED');
    });

    it('should return 400 for invalid channel', async () => {
      await request(app.getHttpServer())
        .patch('/buyer/notification-preferences')
        .set('Authorization', bearer(BUYER_ADDRESS))
        .send({
          channels: ['INVALID'],
          mutedNotifications: [],
        })
        .expect(400);
    });

    it('should return 401 without authentication', async () => {
      await request(app.getHttpServer())
        .patch('/buyer/notification-preferences')
        .send({
          channels: ['EMAIL'],
          mutedNotifications: [],
        })
        .expect(401);
    });
  });
});
