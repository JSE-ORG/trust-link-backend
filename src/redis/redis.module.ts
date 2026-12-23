import { Global, Module } from '@nestjs/common';
import { ConfigService } from '../config/config.service';
import { Redis } from 'ioredis';

export const REDIS_CLIENT = 'REDIS_CLIENT';

@Global()
@Module({
  providers: [
    {
      provide: REDIS_CLIENT,
      useFactory: (config: ConfigService): Redis | undefined => {
        const redisUrl = config.get<string>('REDIS_URL');
        if (!redisUrl) {
          return undefined;
        }
        return new Redis(redisUrl);
      },
      inject: [ConfigService],
    },
  ],
  exports: [REDIS_CLIENT],
})
export class RedisModule {}
