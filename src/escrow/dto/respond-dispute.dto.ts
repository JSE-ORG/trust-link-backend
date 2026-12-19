import { PickType } from '@nestjs/swagger';
import { OpenDisputeDto } from './open-dispute.dto';

/**
 * Request body for the other party's response to a dispute (#1394).
 *
 * Reuses the description and evidence URL rules of {@link OpenDisputeDto}
 * (20-2000 characters; up to 10 URLs of at most 500 characters), so both
 * sides are held to the same validation.
 */
export class RespondDisputeDto extends PickType(OpenDisputeDto, [
  'description',
  'evidenceUrls',
] as const) {}
