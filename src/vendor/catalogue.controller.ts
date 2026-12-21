import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiOkResponse,
  ApiOperation,
  ApiResponse,
  ApiTags,
  ApiQuery,
  ApiParam,
} from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { THROTTLE_WINDOW_MS } from '../common/security/throttle.config';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { JwtGuard } from '../auth/guards/jwt.guard';
import type { AuthUser } from '../auth/auth-user';
import { CatalogueService } from './catalogue.service';
import { CreateCatalogueItemDto } from './dto/create-catalogue-item.dto';
import { UpdateCatalogueItemDto } from './dto/update-catalogue-item.dto';
import { CatalogueItemResponseDto } from './dto/catalogue-item-response.dto';

@ApiTags('Vendor')
@ApiBearerAuth()
@Controller('vendor/catalogue')
@UseGuards(JwtGuard)
export class CatalogueController {
  constructor(private readonly catalogueService: CatalogueService) {}

  @ApiOperation({ summary: 'Create a catalogue item' })
  @ApiCreatedResponse({
    description: 'Catalogue item created.',
    type: CatalogueItemResponseDto,
  })
  @ApiResponse({ status: 400, description: 'Invalid item data.' })
  @ApiResponse({ status: 401, description: 'Unauthorized.' })
  @ApiResponse({ status: 409, description: 'SKU already exists.' })
  @ApiResponse({ status: 429, description: 'Too many requests.' })
  @Post()
  @HttpCode(HttpStatus.CREATED)
  @Throttle({ default: { limit: 20, ttl: THROTTLE_WINDOW_MS } })
  create(
    @Body() dto: CreateCatalogueItemDto,
    @CurrentUser() user: AuthUser,
  ): Promise<CatalogueItemResponseDto> {
    return this.catalogueService.create(user.address, dto);
  }

  @ApiOperation({ summary: 'List catalogue items for vendor' })
  @ApiOkResponse({
    description: 'Catalogue items list returned.',
    schema: {
      properties: {
        items: { type: 'array', items: { $ref: '#/components/schemas/CatalogueItemResponseDto' } },
        total: { type: 'number' },
        page: { type: 'number' },
        limit: { type: 'number' },
      },
    },
  })
  @ApiResponse({ status: 400, description: 'Invalid pagination parameters.' })
  @ApiResponse({ status: 401, description: 'Unauthorized.' })
  @ApiResponse({ status: 429, description: 'Too many requests.' })
  @ApiQuery({ name: 'page', required: false, type: Number, example: 1 })
  @ApiQuery({ name: 'limit', required: false, type: Number, example: 20 })
  @Get()
  @Throttle({ default: { limit: 50, ttl: THROTTLE_WINDOW_MS } })
  list(
    @Query('page') page?: string,
    @Query('limit') limit?: string,
    @CurrentUser() user?: AuthUser,
  ) {
    const pageNum = page ? Math.max(1, parseInt(page, 10)) : 1;
    const limitNum = limit ? Math.max(1, Math.min(100, parseInt(limit, 10))) : 20;
    return this.catalogueService.list(user!.address, pageNum, limitNum);
  }

  @ApiOperation({ summary: 'Get a catalogue item' })
  @ApiOkResponse({
    description: 'Catalogue item returned.',
    type: CatalogueItemResponseDto,
  })
  @ApiResponse({ status: 401, description: 'Unauthorized.' })
  @ApiResponse({ status: 404, description: 'Catalogue item not found.' })
  @ApiResponse({ status: 429, description: 'Too many requests.' })
  @ApiParam({ name: 'id', description: 'Catalogue item ID' })
  @Get(':id')
  @Throttle({ default: { limit: 50, ttl: THROTTLE_WINDOW_MS } })
  getById(
    @Param('id') id: string,
    @CurrentUser() user: AuthUser,
  ): Promise<CatalogueItemResponseDto> {
    return this.catalogueService.getById(id, user.address);
  }

  @ApiOperation({ summary: 'Update a catalogue item' })
  @ApiOkResponse({
    description: 'Catalogue item updated.',
    type: CatalogueItemResponseDto,
  })
  @ApiResponse({ status: 400, description: 'Invalid update data.' })
  @ApiResponse({ status: 401, description: 'Unauthorized.' })
  @ApiResponse({ status: 404, description: 'Catalogue item not found.' })
  @ApiResponse({ status: 409, description: 'SKU already exists.' })
  @ApiResponse({ status: 429, description: 'Too many requests.' })
  @ApiParam({ name: 'id', description: 'Catalogue item ID' })
  @Patch(':id')
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 20, ttl: THROTTLE_WINDOW_MS } })
  update(
    @Param('id') id: string,
    @Body() dto: UpdateCatalogueItemDto,
    @CurrentUser() user: AuthUser,
  ): Promise<CatalogueItemResponseDto> {
    return this.catalogueService.update(id, user.address, dto);
  }

  @ApiOperation({ summary: 'Delete a catalogue item' })
  @ApiResponse({ status: 204, description: 'Catalogue item deleted.' })
  @ApiResponse({ status: 401, description: 'Unauthorized.' })
  @ApiResponse({ status: 404, description: 'Catalogue item not found.' })
  @ApiResponse({ status: 429, description: 'Too many requests.' })
  @ApiParam({ name: 'id', description: 'Catalogue item ID' })
  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @Throttle({ default: { limit: 20, ttl: THROTTLE_WINDOW_MS } })
  delete(
    @Param('id') id: string,
    @CurrentUser() user: AuthUser,
  ): Promise<void> {
    return this.catalogueService.delete(id, user.address);
  }
}
