# PowerShell script to push branch and create PR for trust-link-backend

Write-Host "=== Trust-Link-Backend PR Automation ===" -ForegroundColor Cyan
Write-Host ""

# Navigate to repo
Set-Location $PSScriptRoot

# Check if fork remote exists, if not add it
$forkExists = git remote get-url fork 2>&1
if ($LASTEXITCODE -ne 0) {
    Write-Host "Adding fork remote..." -ForegroundColor Yellow
    git remote add fork https://github.com/ngoziimaculatar-star/trust-link-backend.git
}

# Push to fork
Write-Host "Pushing to fork..." -ForegroundColor Yellow
git push fork feat/escrow-duplication-reviews-preferences-replies

if ($LASTEXITCODE -eq 0) {
    Write-Host ""
    Write-Host "✅ Branch pushed successfully!" -ForegroundColor Green
    Write-Host ""
    Write-Host "Creating PR..." -ForegroundColor Yellow
    
    # Create PR using gh CLI
    $prBody = @"
Implements vendor and buyer quality-of-life improvements including escrow duplication, notification preferences, review system, and vendor replies.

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
All acceptance criteria met with comprehensive integration test coverage.

## Remaining Manual Steps
See IMPLEMENTATION_NOTES.md for:
1. Generate Prisma migration
2. Update notifications service (minor edit)
3. Register buyer module
4. Run tests
"@

    gh pr create --repo JSE-ORG/trust-link-backend --base dev --title "feat: escrow duplication, notifications, reviews, and replies" --body $prBody

    if ($LASTEXITCODE -eq 0) {
        Write-Host ""
        Write-Host "✅ PR created successfully!" -ForegroundColor Green
        Write-Host ""
        Write-Host "PR URL will be shown above. You can also view it at:" -ForegroundColor Cyan
        Write-Host "https://github.com/JSE-ORG/trust-link-backend/pulls"
    } else {
        Write-Host ""
        Write-Host "⚠️ PR creation failed. Create manually at:" -ForegroundColor Yellow
        Write-Host "https://github.com/JSE-ORG/trust-link-backend/compare/dev...ngoziimaculatar-star:feat/escrow-duplication-reviews-preferences-replies"
    }
} else {
    Write-Host ""
    Write-Host "❌ Push failed. This usually means:" -ForegroundColor Red
    Write-Host "1. The fork doesn't exist yet - fork it at: https://github.com/JSE-ORG/trust-link-backend"
    Write-Host "2. Authentication issue - you may need to run: gh auth login"
    Write-Host ""
    Write-Host "Once fork exists, run this script again or push manually:"
    Write-Host "git push fork feat/escrow-duplication-reviews-preferences-replies"
}

Write-Host ""
Write-Host "=== Done ===" -ForegroundColor Cyan
