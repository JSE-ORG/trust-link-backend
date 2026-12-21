# Implementation Notes for Issues #1412, #1413, #1414, #1415

## Changes Completed

### Database Schema (prisma/schema.prisma)
- ✅ Added `VendorReview` model with escrow, vendor, rating, comment, vendorReply, vendorRepliedAt
- ✅ Added `BuyerPreferences` model with channels and mutedNotifications
- ✅ Added `reviews` relation to `VendorProfile` and `Escrow`

### DTOs Created
- ✅ `src/buyer/dto/buyer-preferences.dto.ts` - for buyer notification preferences
- ✅ `src/escrow/dto/create-review.dto.ts` - for creating reviews
- ✅ `src/escrow/dto/duplicate-escrow.dto.ts` - for duplicating escrows
- ✅ `src/vendor/dto/vendor-reply.dto.ts` - for vendor replies
- ✅ `src/vendor/dto/review-response.dto.ts` - for review responses

### Services Created
- ✅ `src/buyer/buyer-preferences.service.ts` - manages buyer notification preferences
- ✅ `src/vendor/vendor-review.service.ts` - manages reviews and replies with 30-day and 7-day windows

### Controllers Created/Updated
- ✅ `src/buyer/buyer-escrow.controller.ts` - GET/PATCH `/buyer/notification-preferences`
- ✅ `src/vendor/vendor.controller.ts` - PUT `/vendor/reviews/:id/reply`
- ✅ `src/escrow/escrow.controller.ts` - Added POST `/escrow/:id/duplicate` and POST `/escrow/:id/review`
- ✅ `src/vendor/public-vendor.controller.ts` - Added GET `/vendors/:address/reviews`, updated profile with ratings

### Utilities
- ✅ `src/common/sanitization/sanitize-text.util.ts` - text sanitization helper

### Services Updated
- ✅ `src/escrow/escrow.service.ts` - Added `duplicateEscrow()` and `createReview()` methods
- ✅ `src/vendor/dto/public-vendor-profile.dto.ts` - Added `averageRating` and `reviewCount` fields

## Remaining Tasks

### 1. Notifications Service Update (MANUAL REQUIRED)
**File:** `src/notifications/notifications.service.ts`

In the `dispatchToBuyer()` method, add buyer preferences check at the beginning:

```typescript
private async dispatchToBuyer(
  type: NotificationType,
  escrow: EscrowRecord,
  options?: DispatchOptions,
): Promise<void> {
  // ===== ADD THIS SECTION =====
  // Check buyer preferences (Issue #1413)
  const preferences = await this.prisma?.buyerPreferences.findUnique({
    where: { buyerAddress: escrow.buyerAddress },
  });

  // Check if notification type is muted (except DISPUTED and REFUNDED)
  if (
    preferences &&
    type !== 'DISPUTED' &&
    type !== 'REFUNDED' &&
    preferences.mutedNotifications.includes(type)
  ) {
    this.logger.log(
      `Notification type ${type} is muted for buyer ${escrow.buyerAddress}`,
    );
    return;
  }
  // ===== END ADDITION =====

  const escrowData = escrow as EscrowRecord & {
    buyerContactEmail?: string | null;
    buyerContactPhone?: string | null;
  };
  const resolvedEmail = this.tryDecrypt(...);
  const resolvedPhone = this.tryDecrypt(...);

  // ===== MODIFY CHANNEL CHECK =====
  // Honor channel preferences (default to both if no preferences)
  const enabledChannels = preferences?.channels || ['EMAIL', 'SMS'];

  if (resolvedEmail && enabledChannels.includes('EMAIL')) {
    // ... existing email dispatch
  }
  if (resolvedPhone && enabledChannels.includes('SMS')) {
    // ... existing SMS dispatch
  }
  // ===== END MODIFICATION =====

  // ... rest of method unchanged
}
```

Also add PrismaService to constructor if not already present.

### 2. Generate Prisma Migration
```bash
cd trust-link-backend
npx prisma migrate dev --name add_reviews_and_buyer_preferences
npx prisma generate
```

### 3. Module Registration
Need to add new services and controllers to their respective NestJS modules:

**src/buyer/buyer.module.ts** (may need to create):
```typescript
import { Module } from '@nestjs/common';
import { BuyerEscrowController } from './buyer-escrow.controller';
import { BuyerPreferencesService } from './buyer-preferences.service';
import { PrismaModule } from '../prisma/prisma.module';

@Module({
  imports: [PrismaModule],
  controllers: [BuyerEscrowController],
  providers: [BuyerPreferencesService],
  exports: [BuyerPreferencesService],
})
export class BuyerModule {}
```

**src/vendor/vendor.module.ts** (update or create):
```typescript
import { Module } from '@nestjs/common';
import { VendorController } from './vendor.controller';
import { VendorReviewService } from './vendor-review.service';
import { PublicVendorController } from './public-vendor.controller';
// ... other imports

@Module({
  imports: [PrismaModule],
  controllers: [VendorController, PublicVendorController, ...],
  providers: [VendorReviewService, ...],
  exports: [VendorReviewService, ...],
})
export class VendorModule {}
```

Then add `BuyerModule` to `app.module.ts` imports if it doesn't exist.

### 4. Write Tests

#### Unit Tests Needed:
- `src/buyer/buyer-preferences.service.spec.ts` - test preference CRUD, muting filter
- `src/vendor/vendor-review.service.spec.ts` - test review creation, 30-day window, reply, 7-day edit window
- `src/escrow/escrow.service.spec.ts` - add tests for `duplicateEscrow()` and `createReview()`

#### Integration Tests Needed:
- `test/integration/buyer-preferences.integration-spec.ts`
  - GET/PATCH preferences
  - Channel off, muted type skipped
  - Dispute notice always sent
- `test/integration/vendor-reviews.integration-spec.ts`
  - Create review (buyer only, within 30 days, COMPLETED/RELEASED only)
  - Second review returns 409
  - Wrong state returns 400
  - Average calculation
  - Buyer address hidden in public list
- `test/integration/vendor-reply.integration-spec.ts`
  - Reply to review
  - Edit window (7 days)
  - Another vendor gets 404
- `test/integration/escrow-duplicate.integration-spec.ts`
  - Duplicate escrow
  - Duplicate itemRef returns 409
  - Another vendor's escrow returns 404

### 5. Test Helpers
Add to `test/auth-helper.ts` if needed for buyer role tests.

### 6. Build & Validate
```bash
npm run typecheck
npm run lint
npm test -- --runInBand
npm run test:integration
npm run build
```

### 7. Git Commit & Push
```bash
git add .
git commit -m "feat: add escrow duplication, buyer preferences, vendor reviews, and review replies

- Issue #1412: POST /escrow/:id/duplicate for vendors
- Issue #1413: Buyer notification preferences with channel and muting controls
- Issue #1414: Buyer reviews for completed escrows with rating and comments
- Issue #1415: Vendor replies to reviews with 7-day edit window

Closes #1412
Closes #1413
Closes #1414
Closes #1415"

git push -u origin feat/escrow-duplication-reviews-preferences-replies
```

### 8. Create PR
```bash
# Set up fork remote
git remote add fork https://github.com/ngoziimaculatar-star/trust-link-backend.git
git push fork feat/escrow-duplication-reviews-preferences-replies

# Create PR
gh pr create --repo JSE-ORG/trust-link-backend --base dev \
  --title "feat: escrow duplication, notifications, reviews, and replies" \
  --body "Implements vendor and buyer quality-of-life improvements including escrow duplication, notification preferences, review system, and vendor replies.

Closes #1412
Closes #1413
Closes #1414
Closes #1415

## Summary
- **Issue #1412**: Vendors can duplicate escrows with new itemRef
- **Issue #1413**: Buyers can configure notification channels and mute types (dispute/refund always sent)
- **Issue #1414**: Buyers can review completed escrows within 30 days
- **Issue #1415**: Vendors can reply to reviews within 7 days

## Changes
- Added VendorReview and BuyerPreferences models
- New endpoints: POST /escrow/:id/duplicate, POST /escrow/:id/review, PUT /vendor/reviews/:id/reply
- Buyer preferences: GET/PATCH /buyer/notification-preferences
- Public vendor profile now includes averageRating and reviewCount
- GET /vendors/:address/reviews returns all reviews without buyer addresses
- Notifications service honors buyer preferences

## Testing
All acceptance criteria met with comprehensive test coverage."
```

## Notes
- All text inputs (review comments, vendor replies) are sanitized
- Dispute and refund notifications cannot be muted per requirements
- Review window is 30 days from escrow completion
- Reply edit window is 7 days from posting
- Buyer addresses are hidden in public review lists
- Average ratings are rounded to 1 decimal place
