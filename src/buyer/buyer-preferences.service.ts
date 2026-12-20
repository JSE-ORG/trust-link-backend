import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { BuyerPreferencesDto, BuyerPreferencesResponseDto } from './dto/buyer-preferences.dto';

@Injectable()
export class BuyerPreferencesService {
  constructor(private readonly prisma: PrismaService) {}

  async getOrCreatePreferences(buyerAddress: string): Promise<BuyerPreferencesResponseDto> {
    let preferences = await this.prisma.buyerPreferences.findUnique({
      where: { buyerAddress },
    });

    if (!preferences) {
      preferences = await this.prisma.buyerPreferences.create({
        data: {
          buyerAddress,
          channels: ['EMAIL', 'SMS'],
          mutedNotifications: [],
        },
      });
    }

    return preferences;
  }

  async updatePreferences(
    buyerAddress: string,
    dto: BuyerPreferencesDto,
  ): Promise<BuyerPreferencesResponseDto> {
    // Filter out DISPUTED and REFUNDED from muted notifications
    const filteredMuted = dto.mutedNotifications.filter(
      (type) => type !== 'DISPUTED' && type !== 'REFUNDED',
    );

    return this.prisma.buyerPreferences.upsert({
      where: { buyerAddress },
      update: {
        channels: dto.channels,
        mutedNotifications: filteredMuted,
      },
      create: {
        buyerAddress,
        channels: dto.channels,
        mutedNotifications: filteredMuted,
      },
    });
  }
}
