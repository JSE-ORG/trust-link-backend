import {
  Body,
  Controller,
  Get,
  Patch,
  UseGuards,
} from '@nestjs/common';
import {
  ApiTags,
  ApiOperation,
  ApiResponse,
  ApiBearerAuth,
} from '@nestjs/swagger';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import type { AuthUser } from '../auth/auth-user';
import { JwtGuard } from '../auth/guards/jwt.guard';
import { BuyerPreferencesService } from './buyer-preferences.service';
import { BuyerPreferencesDto, BuyerPreferencesResponseDto } from './dto/buyer-preferences.dto';

@ApiTags('Buyer')
@ApiBearerAuth()
@UseGuards(JwtGuard)
@Controller('buyer')
export class BuyerEscrowController {
  constructor(
    private readonly preferencesService: BuyerPreferencesService,
  ) {}

  @ApiOperation({
    summary: 'Get buyer notification preferences',
    description: 'Retrieve current notification channel and muting preferences for authenticated buyer',
  })
  @ApiResponse({
    status: 200,
    description: 'Preferences retrieved successfully',
    type: BuyerPreferencesResponseDto,
  })
  @Get('notification-preferences')
  async getPreferences(
    @CurrentUser() user: AuthUser,
  ): Promise<BuyerPreferencesResponseDto> {
    return this.preferencesService.getOrCreatePreferences(user.address);
  }

  @ApiOperation({
    summary: 'Update buyer notification preferences',
    description: 'Update notification channels and muted notification types. Dispute and refund notices cannot be muted.',
  })
  @ApiResponse({
    status: 200,
    description: 'Preferences updated successfully',
    type: BuyerPreferencesResponseDto,
  })
  @Patch('notification-preferences')
  async updatePreferences(
    @CurrentUser() user: AuthUser,
    @Body() dto: BuyerPreferencesDto,
  ): Promise<BuyerPreferencesResponseDto> {
    return this.preferencesService.updatePreferences(user.address, dto);
  }
}
