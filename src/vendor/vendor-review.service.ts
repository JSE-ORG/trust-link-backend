import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { PrismaClient } from '@prisma/client';
import { CreateReviewDto } from '../escrow/dto/create-review.dto';
import { ReviewResponseDto } from './dto/review-response.dto';

const REVIEW_WINDOW_DAYS = 30;

export interface VendorRatingStats {
  averageRating: number | null;
  reviewCount: number;
}

@Injectable()
export class VendorReviewService {
  constructor(private readonly prisma: PrismaClient) {}

  /**
   * Creates a review for a completed escrow.
   * Reviews can only be created by the buyer within 30 days of completion.
   */
  async createReview(
    escrowId: string,
    buyerAddress: string,
    dto: CreateReviewDto,
  ): Promise<ReviewResponseDto> {
    // Fetch escrow with vendor relation
    const escrow = await this.prisma.escrow.findUnique({
      where: { id: escrowId },
      include: { vendor: true },
    });

    if (!escrow) {
      throw new NotFoundException('Escrow not found');
    }

    if (escrow.buyerAddress !== buyerAddress) {
      throw new ForbiddenException('Only the buyer can review this escrow');
    }

    if (!['COMPLETED', 'RELEASED'].includes(escrow.state)) {
      throw new BadRequestException(
        'Escrow must be COMPLETED or RELEASED to review',
      );
    }

    // Check review window (30 days from completion)
    const completionDate = escrow.completedAt || escrow.createdAt;
    const daysSinceCompletion =
      (Date.now() - completionDate.getTime()) / (1000 * 60 * 60 * 24);
    if (daysSinceCompletion > REVIEW_WINDOW_DAYS) {
      throw new BadRequestException(
        `Review window expired (${REVIEW_WINDOW_DAYS} days)`,
      );
    }

    // Check if review already exists
    const existing = await this.prisma.vendorReview.findUnique({
      where: { escrowId },
    });
    if (existing) {
      throw new ConflictException('Review already exists for this escrow');
    }

    // Create review
    const review = await this.prisma.vendorReview.create({
      data: {
        escrowId,
        vendorAddress: escrow.vendorAddress,
        rating: dto.rating,
        comment: dto.comment ?? null,
      },
    });

    return this.toResponseDto(review);
  }

  /**
   * Gets all visible reviews for a vendor (excludes hidden reviews).
   */
  async getVendorReviews(vendorAddress: string): Promise<ReviewResponseDto[]> {
    const reviews = await this.prisma.vendorReview.findMany({
      where: {
        vendorAddress,
        hiddenAt: null,
      },
      orderBy: { createdAt: 'desc' },
    });

    return reviews.map((review) => this.toResponseDto(review));
  }

  /**
   * Gets the average rating and review count for a vendor (excludes hidden reviews).
   */
  async getVendorAverageRating(
    vendorAddress: string,
  ): Promise<VendorRatingStats> {
    const result = await this.prisma.vendorReview.aggregate({
      where: {
        vendorAddress,
        hiddenAt: null,
      },
      _avg: {
        rating: true,
      },
      _count: {
        id: true,
      },
    });

    return {
      averageRating: result._avg.rating ?? null,
      reviewCount: result._count.id,
    };
  }

  private toResponseDto(review: {
    id: string;
    escrowId: string;
    vendorAddress: string;
    rating: number;
    comment: string | null;
    createdAt: Date;
    vendorReply: string | null;
    vendorRepliedAt: Date | null;
  }): ReviewResponseDto {
    return {
      id: review.id,
      escrowId: review.escrowId,
      vendorAddress: review.vendorAddress,
      rating: review.rating,
      comment: review.comment,
      createdAt: review.createdAt,
      vendorReply: review.vendorReply,
      vendorRepliedAt: review.vendorRepliedAt,
    };
  }
}
